import { beforeEach, expect, it, vi } from "vitest";
import { startBuildTurn } from "@/modules/app/build/start-turn";
import { StudioRefService } from "@/modules/app/studio-ref.service";

const { redis, lookup, begin } = vi.hoisted(() => ({
  redis: { set: vi.fn(), eval: vi.fn(), del: vi.fn() },
  lookup: vi.fn(),
  begin: vi.fn(),
}));
vi.mock("@/lib/app-runtime", () => ({ loadAppRuntimeEnv: () => ({}), sseStream: vi.fn() }));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => redis }));
vi.mock("@/lib/e2b-sessions", () => ({ getSession: lookup }));
vi.mock("@/lib/session-events", () => ({ getActiveTurn: vi.fn(), getLog: vi.fn(), beginTurn: begin }));

const live = { sessionId: "s_live", state: "active", sandboxId: "sandbox", buildSessionId: "project", userId: "owner" };
const buildSession = { findUnique: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() };
const refs = new StudioRefService({ buildSession } as never);
const runBuildTurnTask = vi.fn();
const snapshot = vi.spyOn(refs, "findRestorableSnapshotId");

function start(sessionId?: string) {
  return startBuildTurn(
    { refs, prisma: { buildSession }, turns: { runBuildTurnTask } } as never,
    { buildSessionId: "project", message: "Edit", sessionId, asyncStart: true },
    { userId: "owner", reservation: null }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  buildSession.findUnique.mockResolvedValue({ userId: "owner", runtimeSessionId: "s_live" });
  buildSession.updateMany.mockResolvedValue({ count: 1 });
  redis.set.mockResolvedValue("OK");
  redis.eval.mockResolvedValue(1);
  redis.del.mockResolvedValue(1);
  lookup.mockResolvedValue(live);
  snapshot.mockResolvedValue(null);
  runBuildTurnTask.mockResolvedValue(undefined);
  begin.mockResolvedValue({ turnId: "turn" });
});

it("uses the current project runtime even if an old tab still has the previous one", async () => {
  await start("s_old");
  expect(lookup).not.toHaveBeenCalledWith("s_old");
  expect(runBuildTurnTask).toHaveBeenCalledWith(expect.objectContaining({ session: live, runtimeSessionId: "s_live", restoreFromSid: null, planBeforeWorkspace: false }));
  expect(buildSession.updateMany).toHaveBeenCalledWith({
    where: { id: "project", userId: "owner", runtimeSessionId: "s_live" }, data: { runtimeSessionId: "s_live" },
  });
});

it("never displaces a preview restore or starts a blank runtime while its lease is held", async () => {
  redis.set.mockResolvedValueOnce("OK").mockResolvedValueOnce(null);
  await expect(start()).rejects.toMatchObject({ status: 409 });
  expect(redis.set).toHaveBeenLastCalledWith("atoms:app-runtime:owner:project", expect.any(String), "PX", 120000, "NX");
  expect(redis.eval).not.toHaveBeenCalled();
  expect(buildSession.updateMany).not.toHaveBeenCalled();
  expect(begin).not.toHaveBeenCalled();
});

it("rejects a replacement that won admission before the binding write", async () => {
  buildSession.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(start()).rejects.toMatchObject({ status: 409 });
  expect(begin).not.toHaveBeenCalled();
  expect(redis.del).toHaveBeenCalledOnce();
});

it("rejects replacement of a sandbox under the same runtime id", async () => {
  lookup.mockResolvedValueOnce({ ...live, sandboxId: "previous" });
  await expect(start()).rejects.toMatchObject({ status: 409 });
  expect(buildSession.updateMany).not.toHaveBeenCalled();
});

it.each([true, false])("only allocates during first build (saved: %s)", async (saved) => {
  buildSession.findUnique.mockResolvedValue({ userId: "owner", runtimeSessionId: saved ? "s_gone" : null });
  lookup.mockResolvedValue(null);
  snapshot.mockResolvedValue(saved ? "snapshot" : null);
  if (saved) {
    await expect(start()).rejects.toMatchObject({ status: 409 });
    expect(buildSession.updateMany).not.toHaveBeenCalled();
    expect(runBuildTurnTask).not.toHaveBeenCalled();
    return;
  }
  await start();
  expect(runBuildTurnTask).toHaveBeenCalledWith(expect.objectContaining({
    runtimeSessionId: expect.stringMatching(/^s_[a-f0-9]+$/), session: null, restoreFromSid: null, planBeforeWorkspace: true,
  }));
});

it("propagates Redis outages instead of inferring a missing runtime", async () => {
  lookup.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("unavailable"));
  buildSession.findFirst.mockResolvedValue({ id: "project", userId: "owner", runtimeSessionId: "s_live" });
  await expect(refs.resolveRuntimeSessionRef("project", { id: "owner" })).rejects.toThrow("unavailable");
});
