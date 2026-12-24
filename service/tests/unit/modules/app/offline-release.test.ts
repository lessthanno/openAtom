import { expect, it, vi } from "vitest";
import { unpublish } from "@/modules/app/publish/teardown";
import { deployStatus, deployStream } from "@/modules/app/publish/deploy-stream";

const redis = vi.hoisted(() => ({
  get: vi.fn(), del: vi.fn(), hdel: vi.fn(), exec: vi.fn().mockResolvedValue([]), xrange: vi.fn(),
  multi() { return this; },
}));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => redis }));
const url = "https://old.example.test";
const draft = { id: "a", creatorId: "owner", buildSessionId: "project", status: "DRAFT", deployedUrl: null, flyAppName: null, sid: "runtime" };
function fixture() {
  vi.clearAllMocks();
  redis.get.mockResolvedValue(JSON.stringify({ state: "done", url, flyAppName: "old" }));
  const tx = { agent: { update: vi.fn() }, buildSession: { update: vi.fn() } };
  const refs = { resolveOwnedAppRef: async () => ({
    agent: draft, buildSessionId: null, buildSession: { id: "project", runtimeSessionId: "runtime", builtAgentUrl: url },
  }) };
  const resources = { refs, prisma: { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } } as never;
  return { resources, tx };
}

it("clears the associated project and both runtime and editor caches without touching data", async () => {
  const { resources, tx } = fixture();
  await unpublish(resources, "project");
  expect(tx.buildSession.update).toHaveBeenCalledWith({ where: { id: "project", userId: "owner" }, data: { builtAgentUrl: null } });
  for (const id of ["project", "runtime"]) {
    expect(redis.del).toHaveBeenCalledWith(...["state", "events", "seq"].map(s => "atoms:app-deploy:" + id + ":" + s));
  }
  expect(redis.exec).toHaveBeenCalledOnce();
});
it("does not present a completed cached release after refreshing a draft", async () => {
  const { resources } = fixture();
  expect(await deployStatus(resources, "project")).toMatchObject({ state: "idle", url: null, flyAppName: null });
  const { stream } = deployStream(resources, "project", 0);
  let text = "";
  for await (const bytes of stream) text += bytes.toString();
  expect(text.trim()).toBe("data: [DONE]");
  expect(redis.xrange).not.toHaveBeenCalled();
  redis.get.mockResolvedValue(JSON.stringify({ state: "running", phase: "packaging" }));
  expect(await deployStatus(resources, "project")).toMatchObject({ state: "running", phase: "packaging" });
});
it("propagates database failures before invalidating caches", async () => {
  const { resources, tx } = fixture();
  tx.buildSession.update.mockRejectedValue(new Error("DB failure"));
  await expect(unpublish(resources, "project")).rejects.toThrow("DB failure");
  expect(redis.exec).not.toHaveBeenCalled();
});
