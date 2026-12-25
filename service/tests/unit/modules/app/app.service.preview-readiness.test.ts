import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSession } from "@/lib/e2b-sessions";
import { getActiveTurn, getCurrentEventSeq, getLog, getTurnStatusEnvelope, subscribe } from "@/lib/session-events";
import { isStudioImplementationRuntimeInterruption } from "@/modules/app/studio-turn-support";
import { Sandbox } from "e2b";
import { createStudioServices } from "../../../helpers/studio-services";

vi.mock("e2b", () => ({
  Sandbox: { connect: vi.fn(), create: vi.fn() },
}));

vi.mock("@/lib/e2b-sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/e2b-sessions")>();
  return {
    ...actual,
    getSession: vi.fn(),
  };
});

vi.mock("@/lib/session-events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-events")>();
  return {
    ...actual,
    getActiveTurn: vi.fn(),
    getCurrentEventSeq: vi.fn(),
    getLog: vi.fn(),
    getTurnStatusEnvelope: vi.fn(),
    subscribe: vi.fn(),
  };
});

beforeEach(() => {
  vi.mocked(Sandbox.connect).mockReset();
  vi.mocked(getSession).mockReset();
  vi.mocked(getSession).mockResolvedValue(null);
  vi.mocked(getActiveTurn).mockReset();
  vi.mocked(getCurrentEventSeq).mockReset();
  vi.mocked(getLog).mockReset();
  vi.mocked(getTurnStatusEnvelope).mockReset();
  vi.mocked(getTurnStatusEnvelope).mockResolvedValue({
    activeTurn: false,
    activeTurnId: null,
    activeTurnStartedAt: null,
    cancelling: false,
    cancellingTurnId: null,
  });
  vi.mocked(subscribe).mockReset();
});

function previewService() {
  return createStudioServices(
    { buildSession: { findFirst: vi.fn() } } as never,
    {
      get: vi.fn((key: string) => {
        if (key === "E2B_API_KEY") return "test-key";
        if (key === "E2B_TEMPLATE_ID") return "test-template";
        if (key === "ANTHROPIC_AUTH_TOKEN") return "test-token";
        return undefined;
      }),
    } as never,
    {} as never,
    {} as never,
    { debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() } as never
  );
}

function activeSession() {
  return {
    sessionId: "runtime_1",
    sandboxId: "sbx_1",
    previewUrl: "https://3000-sbx_1.e2b.app",
    workDir: "/home/user/app",
    state: "active" as const,
    turnCount: 1,
    createdAt: 10,
    lastActiveAt: 20,
  };
}

function previewProbeReturning(httpStatus: number) {
  return vi.fn(async (command: string) => {
    if (command === "true") return { exitCode: 0, stdout: "", stderr: "" };
    if (command.includes("/dev/tcp/localhost/3000")) return { exitCode: 0, stdout: "OPEN\n", stderr: "" };
    if (command.includes("__ATOMS_HTTP_STATUS__")) {
      return { exitCode: 0, stdout: `__ATOMS_HTTP_STATUS__=${httpStatus}\nService Unavailable`, stderr: "" };
    }
    if (command.includes("ATOMS_TRANSIENT_SCAFFOLD_V1")) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    throw new Error(`Unexpected command: ${command}`);
  });
}

async function readUntil(stream: NodeJS.ReadableStream, predicate: (value: string) => boolean, timeoutMs = 4_000): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for SSE output: ${output}`)), timeoutMs);
    stream.on("data", (chunk) => {
      output += String(chunk);
      if (!predicate(output)) return;
      clearTimeout(timeout);
      resolve(output);
    });
  });
}

describe("AppBuildService Preview readiness", () => {
  it.each([
    { turnCount: 0, originSid: undefined, expected: "building" },
    { turnCount: 1, originSid: undefined, expected: "active" },
    { turnCount: 0, originSid: "restored", expected: "active" },
  ])("only waits for business routes on fresh builds ($turnCount, $originSid)", async ({ turnCount, originSid, expected }) => {
    const service = previewService();
    const session = { ...activeSession(), turnCount, originSid };
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1", sessionId: session.sessionId, session, buildSessionId: null,
    });
    vi.spyOn(service as never, "restorePreviewIfDeployIdle").mockResolvedValue(false);
    vi.mocked(getTurnStatusEnvelope).mockResolvedValue({
      activeTurn: true, activeTurnId: "current", activeTurnStartedAt: 123, cancelling: false, cancellingTurnId: null,
    });
    const probe = previewProbeReturning(200);
    let pending = true;
    const run = (command: string) => command.includes("backend/src/routes.ts") && pending
      ? Promise.resolve({ stdout: "DEFAULT_SCAFFOLD" }) : probe(command);
    vi.mocked(Sandbox.connect).mockResolvedValue({ commands: { run } } as never);
    await expect(service.status("runtime_1")).resolves.toMatchObject({
      state: expected, previewUrl: expected === "building" ? null : session.previewUrl,
    });
    pending = false;
    await expect(service.status("runtime_1")).resolves.toMatchObject({ state: "active", previewUrl: session.previewUrl });
  });

  it("waits for first source instead of exposing the starter page during an active build", async () => {
    const service = previewService();
    const session = { ...activeSession(), turnCount: 0 };
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session,
      buildSessionId: null,
    });
    vi.spyOn(service as never, "restorePreviewIfDeployIdle").mockResolvedValue(false);
    vi.mocked(getTurnStatusEnvelope).mockResolvedValue({
      activeTurn: true,
      activeTurnId: "turn_current",
      activeTurnStartedAt: 123_456,
      cancelling: false,
      cancellingTurnId: null,
    });
    vi.mocked(Sandbox.connect).mockResolvedValue({
      commands: {
        run: vi.fn(async (command: string) => ({
          stdout: command.includes("/dev/tcp/") ? "OPEN\n" : '__ATOMS_HTTP_STATUS__=200\n<main data-atoms-transient-scaffold="v1">Starter</main>',
        })),
      },
    } as never);
    await expect(service.status("runtime_1")).resolves.toMatchObject({
      state: "building",
      previewUrl: null,
      activeTurn: true,
    });
  });
  it.each(["error", "budget_exceeded", "max_turns", "no_progress"] as const)(
    "routes a %s runtime stop through workspace verification before failure",
    (stopReason) => {
      expect(isStudioImplementationRuntimeInterruption(stopReason)).toBe(true);
    }
  );

  it.each(["end_turn", "cancelled", "sandbox_dead"] as const)("keeps %s out of the recoverable runtime-interruption path", (stopReason) => {
    expect(isStudioImplementationRuntimeInterruption(stopReason)).toBe(false);
  });

  it("keeps status non-active when TCP is open but Next returns HTTP 503", async () => {
    const service = previewService();
    const session = activeSession();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session,
      buildSessionId: null,
    });
    vi.spyOn(service as never, "restorePreviewIfDeployIdle").mockResolvedValue(false);
    vi.mocked(Sandbox.connect).mockResolvedValue({ commands: { run: previewProbeReturning(503) } } as never);
    vi.mocked(getActiveTurn).mockResolvedValue(null);

    await expect(service.status("runtime_1")).resolves.toMatchObject({
      sessionId: "runtime_1",
      state: "starting-preview",
      error: "Preview returned HTTP 503",
    });
  });

  it("keeps status starting-preview while Next still serves its startup page", async () => {
    const service = previewService();
    const session = activeSession();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session,
      buildSessionId: null,
    });
    vi.spyOn(service as never, "restorePreviewIfDeployIdle").mockResolvedValue(false);
    vi.mocked(Sandbox.connect).mockResolvedValue({
      commands: {
        run: vi.fn(async (command: string) => {
          if (command.includes("/dev/tcp/localhost/3000")) return { exitCode: 0, stdout: "OPEN\n", stderr: "" };
          if (command.includes("__ATOMS_HTTP_STATUS__")) {
            return { exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\nPreview is starting. Please retry shortly.", stderr: "" };
          }
          throw new Error(`Unexpected command: ${command}`);
        }),
      },
    } as never);
    vi.mocked(getActiveTurn).mockResolvedValue(null);

    await expect(service.status("runtime_1")).resolves.toMatchObject({
      sessionId: "runtime_1",
      state: "starting-preview",
      error: "Starting preview",
    });
  });

  it("returns a turn-scoped cancellation envelope while Preview is still starting", async () => {
    const service = previewService();
    const session = activeSession();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session,
      buildSessionId: null,
    });
    vi.spyOn(service as never, "restorePreviewIfDeployIdle").mockResolvedValue(false);
    vi.mocked(Sandbox.connect).mockResolvedValue({ commands: { run: previewProbeReturning(503) } } as never);
    vi.mocked(getTurnStatusEnvelope).mockResolvedValue({
      activeTurn: true,
      activeTurnId: "turn_current",
      activeTurnStartedAt: 123_456,
      cancelling: true,
      cancellingTurnId: "turn_current",
    });

    await expect(service.status("runtime_1")).resolves.toMatchObject({
      sessionId: "runtime_1",
      state: "starting-preview",
      activeTurn: true,
      activeTurnId: "turn_current",
      activeTurnStartedAt: 123_456,
      cancelling: true,
      cancellingTurnId: "turn_current",
    });
  });

  it("does not emit session-ready on reconnect until the shared verifier sees HTTP 200", async () => {
    const service = previewService();
    const session = activeSession();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session,
      buildSessionId: null,
    });
    vi.spyOn(service as never, "assertRuntimeOwner").mockResolvedValue(undefined);
    vi.spyOn(service as never, "restorePreviewIfDeployIdle").mockResolvedValue(false);
    vi.mocked(Sandbox.connect).mockResolvedValue({ commands: { run: previewProbeReturning(503) } } as never);
    vi.mocked(getLog).mockResolvedValue({ events: [] } as never);
    vi.mocked(getCurrentEventSeq).mockResolvedValue(0);
    vi.mocked(subscribe).mockReturnValue(vi.fn());

    const { stream } = service.openStream("runtime_1", 0);
    const output = await readUntil(stream, (value) => value.includes('"phase":"preview-not-ready"'));
    stream.destroy();

    expect(output).toContain('"reason":"http-error"');
    expect(output).not.toContain('"phase":"session-ready"');
  });

  it("replays an older turn terminal without closing the active turn stream", async () => {
    const service = previewService();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session: null,
      buildSessionId: "build_1",
    });
    vi.mocked(getLog).mockResolvedValue({
      events: [
        {
          id: 1,
          data: {
            type: "turn_completed",
            __turnEnd: true,
            terminalStatus: "failed",
            summary: "The earlier turn failed after editing one file.",
            fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 2, deletions: 1 }],
            turnId: "turn_old",
          },
        },
        { id: 2, data: { type: "agent_enter", agentKey: "implementation", turnId: "turn_current" } },
      ],
      currentTurn: {
        turnId: "turn_current",
        active: true,
        startedAt: 123_456,
        ownerInstanceId: "worker-current",
        heartbeatAt: 123_999,
      },
      terminalEvent: null,
    } as never);
    vi.mocked(getCurrentEventSeq).mockResolvedValue(2);
    let liveSubscriber: { send: (event: { id: number; data: Record<string, unknown> }) => void } | undefined;
    vi.mocked(subscribe).mockImplementation((_sessionId, _fromId, subscriber) => {
      liveSubscriber = subscriber;
      return vi.fn();
    });

    const { stream } = service.openStream("runtime_1", 0);
    const replay = await readUntil(stream, (value) => value.includes('"agentKey":"implementation"'));

    expect(replay).toContain('"turnId":"turn_old"');
    expect(replay).toContain('"summary":"The earlier turn failed after editing one file."');
    expect(replay).toContain('"turnId":"turn_current"');
    expect(replay).not.toContain("data: [DONE]");

    const completedOutput = readUntil(stream, (value) => value.includes("data: [DONE]"));
    liveSubscriber?.send({
      id: 3,
      data: {
        type: "turn_completed",
        __turnEnd: true,
        terminalStatus: "completed",
        summary: "The current turn completed.",
        turnId: "turn_current",
      },
    });
    const completed = await completedOutput;
    expect(completed).toContain('"summary":"The current turn completed."');
    stream.destroy();
  });

  it("replays a forced-close turn summary before the Preview terminal", async () => {
    const service = previewService();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session: null,
      buildSessionId: "build_1",
    });
    vi.spyOn(service as never, "assertRuntimeOwner").mockResolvedValue(undefined);
    const completion = {
      id: 5,
      data: {
        type: "turn_completed",
        __turnEnd: true,
        terminalStatus: "failed",
        summary: "The sandbox expired. The full activity history and saved work are preserved.",
        turnId: "turn_current",
      },
    };
    const terminal = {
      id: 6,
      data: {
        terminal: true,
        code: "SESSION_EXPIRED",
        message: "The sandbox expired.",
        restorable: true,
        turnId: "turn_current",
      },
    };
    vi.mocked(getLog).mockResolvedValue({ events: [completion, terminal], currentSeq: 6, currentTurn: null, terminalEvent: terminal } as never);

    const { stream } = service.openStream("runtime_1", 0);
    const output = await readUntil(stream, (value) => value.includes("data: [DONE]"));
    expect(output.indexOf('"type":"turn_completed"')).toBeGreaterThan(-1);
    expect(output.indexOf('"terminal":true')).toBeGreaterThan(output.indexOf('"type":"turn_completed"'));
    expect(output).toContain("The full activity history and saved work are preserved.");
    stream.destroy();
  });

  it("keeps a live forced completion open until the following Preview terminal is delivered", async () => {
    const service = previewService();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session: null,
      buildSessionId: "build_1",
    });
    vi.mocked(getLog).mockResolvedValue({
      events: [],
      currentSeq: 0,
      currentTurn: {
        turnId: "turn_current",
        active: true,
        startedAt: 123_456,
        ownerInstanceId: "worker-current",
        heartbeatAt: 123_999,
      },
      terminalEvent: null,
    } as never);
    let liveSubscriber: { send: (event: { id: number; data: Record<string, unknown> }) => void } | undefined;
    vi.mocked(subscribe).mockImplementation((_sessionId, _fromId, subscriber) => {
      liveSubscriber = subscriber;
      return vi.fn();
    });

    const { stream } = service.openStream("runtime_1", 0);
    await readUntil(stream, (value) => value.includes('"type":"turn_active"'));
    await vi.waitFor(() => expect(liveSubscriber).toBeDefined());
    const outputPromise = readUntil(stream, (value) => value.includes("data: [DONE]"));
    liveSubscriber?.send({
      id: 1,
      data: {
        type: "turn_completed",
        __turnEnd: true,
        sessionTerminalFollows: true,
        terminalStatus: "failed",
        summary: "The sandbox expired after editing one file.",
        fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 2, deletions: 1 }],
        turnId: "turn_current",
      },
    });
    liveSubscriber?.send({
      id: 2,
      data: {
        terminal: true,
        code: "SESSION_EXPIRED",
        message: "The sandbox expired.",
        restorable: true,
        turnId: "turn_current",
      },
    });

    const output = await outputPromise;
    expect(output.indexOf('"type":"turn_completed"')).toBeGreaterThan(-1);
    expect(output.indexOf('"terminal":true')).toBeGreaterThan(output.indexOf('"type":"turn_completed"'));
    expect(output).toContain('"path":"app/page.tsx"');
    stream.destroy();
  });

  it("subscribes from the atomic log cursor so a boundary cannot fall between replay and live follow", async () => {
    const service = previewService();
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "runtime_1",
      sessionId: "runtime_1",
      session: null,
      buildSessionId: "build_1",
    });
    vi.mocked(getLog).mockResolvedValue({
      events: [],
      currentSeq: 0,
      currentTurn: {
        turnId: "turn_current",
        active: true,
        startedAt: 123_456,
        ownerInstanceId: "worker-current",
        heartbeatAt: 123_999,
      },
      terminalEvent: null,
    } as never);
    // This later read observes events written after the atomic getLog snapshot.
    // The stream must not use it as the subscribe cursor or those events vanish.
    vi.mocked(getCurrentEventSeq).mockResolvedValue(2);
    let liveSubscriber: { send: (event: { id: number; data: Record<string, unknown> }) => void } | undefined;
    vi.mocked(subscribe).mockImplementation((_sessionId, _fromId, subscriber) => {
      liveSubscriber = subscriber;
      return vi.fn();
    });

    const { stream } = service.openStream("runtime_1", 0);
    try {
      await readUntil(stream, (value) => value.includes('"type":"turn_active"'));
      await vi.waitFor(() => expect(subscribe).toHaveBeenCalled());
      expect(vi.mocked(subscribe).mock.calls[0]?.[1]).toBe(0);
      expect(vi.mocked(subscribe).mock.calls[0]?.[3]).toEqual({ followedTurnId: "turn_current", followedLifecycleId: null });

      const replayedGapOutput = readUntil(stream, (value) => value.includes('"agentKey":"implementation"'));
      liveSubscriber?.send({
        id: 1,
        data: {
          type: "turn_completed",
          __turnEnd: true,
          terminalStatus: "failed",
          summary: "The earlier turn terminal arrived after the snapshot.",
          turnId: "turn_old",
        },
      });
      liveSubscriber?.send({ id: 2, data: { type: "agent_enter", agentKey: "implementation", turnId: "turn_current" } });
      const replayedGap = await replayedGapOutput;
      expect(replayedGap).toContain('"turnId":"turn_old"');
      expect(replayedGap).not.toContain("data: [DONE]");
    } finally {
      stream.destroy();
    }
  });
});
