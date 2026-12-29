import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { close, deleteApp, killRuntimeForAppDelete } from "@/modules/app/build/app-removal";
import { SessionService } from "@/modules/session/session.service";

const mocks = vi.hoisted(() => ({
  kill: vi.fn(), stop: vi.fn(), destroy: vi.fn(), log: vi.fn(),
  session: { sessionId: "runtime", sandboxId: "sandbox", buildSessionId: "project" },
}));
vi.mock("e2b", () => ({ Sandbox: { connect: async () => ({ kill: mocks.kill }) } }));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => ({ exists: async () => 0 }) }));
vi.mock("@/lib/e2b-sessions", () => ({
  getSession: async () => mocks.session, markSessionStateIfCurrent: async () => true, deleteSession: mocks.stop,
}));
vi.mock("@/lib/app-runtime", () => ({ loadAppRuntimeEnv: () => ({}), rewriteFlyDevUrl: (x: string) => x }));
vi.mock("@/lib/session-events", () => ({ getActiveTurn: async () => null }));

const deps = {
  log: { warn: mocks.log },
  refs: {
    assertRuntimeOwner: vi.fn(), resolveOwnedAppRef: mocks.destroy,
    resolveRuntimeSessionRef: () => ({ requestedRef: "runtime", session: mocks.session, buildSessionId: "project" }),
  },
  runtime: { deployLockKey: (s: string) => s },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stop.mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("project deletion policy", () => {
  it.each([true, false])("prevents teardown at both entry points regardless of alias (account protection %s)", async (account) => {
    vi.stubEnv("STUDIO_PROTECT_PROJECTS", account ? "off" : "on");
    const user = { id: "owner", protectProjects: account };
    const repo = {findById: vi.fn(), delete: vi.fn()};
    const sessions = new SessionService(repo as never);
    const reason = { status: 403, response: { code: "PROJECT_DELETION_PROTECTED" } };
    for (const ref of ["project", "runtime", "agent"]) {
      await expect(deleteApp(deps as never, ref, { user })).rejects.toMatchObject(reason);
      await expect(sessions.remove(user, ref)).rejects.toMatchObject(reason);
    }
    for (const op of [repo.findById, repo.delete, mocks.destroy, mocks.kill, mocks.stop]) expect(op).not.toHaveBeenCalled();
  });
  it("preserves normal owner and foreign-account rules outside protected workspaces", async () => {
    vi.stubEnv("STUDIO_PROTECT_PROJECTS", "off");
    const repo = {findById: vi.fn(async () => ({userId:"owner"})), delete: vi.fn()};
    const service = new SessionService(repo as never);
    await expect(service.remove({id:"foreign"}, "ref")).rejects.toMatchObject({status:403});
    expect(repo.delete).not.toHaveBeenCalled();
    await service.remove({id:"owner"}, "ref");
    expect(repo.delete).toHaveBeenCalledExactlyOnceWith("ref", "owner");
  });
});

describe("only acknowledge an actual sandbox kill", () => {
  it.each(["killed","absent","error"])("records %s for both disposal paths", async (state) => {
    if (state === "error") mocks.kill.mockRejectedValue(new Error("transport lost"));
    else mocks.kill.mockResolvedValue(state === "killed");
    const user = {id:"owner"};
    const expected = {killed:state==="killed"};
    await expect(close(deps as never,"runtime",{user})).resolves.toMatchObject(expected);
    await expect(killRuntimeForAppDelete(deps as never,"runtime",user,"project")).resolves.toMatchObject(expected);
    expect(mocks.kill).toHaveBeenCalledTimes(2);
    expect(mocks.stop).toHaveBeenNthCalledWith(1,"runtime", expect.objectContaining({expectedLifecycleId:"sandbox",restorable:true}));
  });
});
