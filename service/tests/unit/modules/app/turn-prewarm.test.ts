import { afterEach, expect, it, vi } from "vitest";
import { Sandbox } from "e2b";
import RedisMock from "ioredis-mock";
import { openTurnWorkspace } from "@/modules/app/turn/open-workspace";
import type { TurnContext } from "@/modules/app/turn/turn-context";
import { requestTurnPlan } from "@/modules/app/turn/turn-plan";
import { StudioTurnCancelledError } from "@/modules/app/turn/planner-answer";

const redis = new RedisMock();
vi.mock("e2b", () => ({ Sandbox: { create: vi.fn() } }));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => redis }));
vi.mock("@/lib/session-events", () => ({ isTurnCancellationRequested: async () => false }));
vi.mock("@/lib/e2b-sessions", () => ({ createSession: async (input: unknown) => input }));
vi.mock("@/modules/app/turn/turn-plan", () => ({ requestTurnPlan: vi.fn() }));
vi.mock("@/modules/app/turn/fresh-dev-starter", () => ({ ensureFreshStudioScaffold: vi.fn() }));
vi.mock("@/lib/studio-db-bootstrap", () => ({ ensureFreshStudioDatabaseBootstrap: vi.fn() }));
vi.mock("@/modules/app/studio-preview-readiness", () => ({ verifyStudioPreviewReadiness: async () => ({ status: "ready" }) }));

afterEach(async () => {
  vi.clearAllMocks();
  await redis.flushall();
});

it.each(["approved", "cancelled", "cold"])("starts clean in parallel, uses the decision once (%s)", async mode => {
  const sandbox = {
    setTimeout: vi.fn().mockResolvedValue(undefined), kill: vi.fn().mockResolvedValue(true),
    getHost: () => "preview.invalid", commands: { run: vi.fn().mockResolvedValue({}) },
  };
  const log = { info: vi.fn(), warn: vi.fn() };
  const ctx = {
    params: { message: "Ask me three questions and wait for approval", planBeforeWorkspace: true },
    services: { log, runtime: { installPreviewProxyRuntime: vi.fn(), refreshSessionDependencyFingerprint: vi.fn().mockResolvedValue(null) } },
    current: { session: null }, env: {}, emit: { phase: vi.fn() }, bindStudioSandboxLifetime: vi.fn(),
    terminalOutcome: { status: "completed" }, result: {}, send: vi.fn(), runtimeSessionId: "provisional",
  } as unknown as TurnContext;
  let approve!: (plan: never) => void;
  let cancel!: (cause: Error) => void;
  vi.mocked(requestTurnPlan).mockReturnValue(new Promise((resolve, reject) => { approve = resolve; cancel = reject; }));
  vi.mocked(Sandbox.create).mockResolvedValue(sandbox as never);
  if (mode === "cold") vi.mocked(Sandbox.create).mockRejectedValueOnce(new Error("busy"));
  const opening = openTurnWorkspace(ctx);
  await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ stage: mode === "cold" ? "failed" : "ready" })));
  expect(Sandbox.create).toHaveBeenCalledOnce();
  expect(requestTurnPlan).toHaveBeenCalledWith(ctx, false);
  expect(sandbox.commands.run).not.toHaveBeenCalled();
  if (mode === "cancelled") {
    cancel(new StudioTurnCancelledError());
    expect(await opening).toBeUndefined();
    expect(ctx.terminalOutcome.status).toBe("cancelled");
    expect(sandbox.kill).toHaveBeenCalledOnce();
    return;
  }
  const plan = { summary: "approved" };
  approve(plan as never);
  const workspace = await opening;
  expect(workspace?.initialPlan).toBe(plan);
  expect(workspace?.session.sessionId).toBe("provisional");
  expect(Sandbox.create).toHaveBeenCalledTimes(mode === "cold" ? 2 : 1);
  expect(sandbox.commands.run).toHaveBeenCalled();
  expect(sandbox.kill).not.toHaveBeenCalled();
});
