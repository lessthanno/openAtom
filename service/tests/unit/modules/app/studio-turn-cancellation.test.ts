import "./studio-restore.setup";
import { describe, expect, it, vi } from "vitest";

import { endTurn, getActiveTurn, getLog, isTurnCancellationRequested, publishEvent, requestTurnCancellation } from "@/lib/session-events";
import { Sandbox } from "e2b";
import { createStudioServices } from "../../../helpers/studio-services";

describe("AppBuildService turn cancellation", () => {
  it("cancels the active turn before its first sandbox has created a SessionRecord", async () => {
    const cancel = vi.fn().mockResolvedValue({ disposition: "missing" });
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "turn_starting" } as never);
    vi.mocked(isTurnCancellationRequested).mockResolvedValue(false);
    const service = createStudioServices(
      {} as never,
      {} as never,
      {} as never,
      { cancel } as never,
      { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never
    );
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "build_1",
      sessionId: "runtime_starting",
      buildSessionId: "build_1",
      session: null,
    });

    await expect(service.cancelTurn("build_1")).resolves.toMatchObject({ ok: true, cancelled: true, turnId: "turn_starting" });

    expect(requestTurnCancellation).toHaveBeenCalledWith("runtime_starting", "turn_starting");
    expect(cancel).toHaveBeenCalledWith("studio:build_1:turn_starting", "build_1");
    expect(Sandbox.connect).not.toHaveBeenCalled();
    expect(publishEvent).toHaveBeenCalledWith("runtime_starting", expect.objectContaining({ phase: "cancelling", turnId: "turn_starting" }));
  });

  it("stops a newly-created sandbox before setup or Planner when cancellation arrived during E2B create", async () => {
    const commandsRun = vi.fn();
    const kill = vi.fn().mockResolvedValue(undefined);
    vi.mocked(Sandbox.create).mockResolvedValue({
      sandboxId: "sbx_starting",
      commands: { run: commandsRun },
      kill,
    } as never);
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "turn_starting", startedAt: 100 } as never);
    vi.mocked(isTurnCancellationRequested).mockResolvedValue(true);
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never);

    await (service as unknown as { runBuildTurnTask: (params: Record<string, unknown>) => Promise<void> }).runBuildTurnTask({
      runtimeSessionId: "runtime_starting",
      turnId: "turn_starting",
      session: null,
      message: "Build a dashboard",
      restoreFromSid: null,
      env: {
        E2B_API_KEY: "test-key",
        E2B_TEMPLATE_ID: "test-template",
        ANTHROPIC_AUTH_TOKEN: "test-token",
        ANTHROPIC_BASE_URL: "https://example.test",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "test-model",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "test-model",
      },
      useHarness: true,
      buildSessionId: "build_1",
      attachments: [],
      history: [],
    });

    expect(Sandbox.create).not.toHaveBeenCalled();
    expect(commandsRun).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(publishEvent).toHaveBeenCalledWith("runtime_starting", expect.objectContaining({ phase: "cancelled", cancelled: true, turnId: "turn_starting" }));
    expect(endTurn).toHaveBeenCalledWith(
      "runtime_starting",
      expect.objectContaining({ status: "cancelled", turnId: "turn_starting", summary: expect.stringContaining("stopped") })
    );
  });

  it("returns promptly when Stop arrives while E2B create is still pending and reaps a late sandbox", async () => {
    let resolveSandbox!: (sandbox: unknown) => void;
    const pendingSandbox = new Promise((resolve) => {
      resolveSandbox = resolve;
    });
    const kill = vi.fn().mockResolvedValue(undefined);
    vi.mocked(Sandbox.create).mockReturnValue(pendingSandbox as never);
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "turn_starting", startedAt: 100 } as never);
    vi.mocked(isTurnCancellationRequested).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never);

    const task = (service as unknown as { runBuildTurnTask: (params: Record<string, unknown>) => Promise<void> }).runBuildTurnTask({
      runtimeSessionId: "runtime_starting",
      turnId: "turn_starting",
      session: null,
      message: "Build a dashboard",
      restoreFromSid: null,
      env: {
        E2B_API_KEY: "test-key",
        E2B_TEMPLATE_ID: "test-template",
        ANTHROPIC_AUTH_TOKEN: "test-token",
        ANTHROPIC_BASE_URL: "https://example.test",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "test-model",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "test-model",
      },
      useHarness: true,
      buildSessionId: "build_1",
      attachments: [],
      history: [],
    });

    await expect(task).resolves.toBeUndefined();
    expect(Sandbox.create).toHaveBeenCalledTimes(1);
    expect(publishEvent).toHaveBeenCalledWith("runtime_starting", expect.objectContaining({ phase: "cancelled", cancelled: true, turnId: "turn_starting" }));
    expect(endTurn).toHaveBeenCalledWith(
      "runtime_starting",
      expect.objectContaining({ status: "cancelled", turnId: "turn_starting", summary: expect.stringContaining("stopped") })
    );

    resolveSandbox({ kill });
    await pendingSandbox;
    await Promise.resolve();
    await Promise.resolve();
    expect(kill).toHaveBeenCalledTimes(1);
  });

  it("stops polling cancellation after E2B create rejects", async () => {
    vi.useFakeTimers();
    vi.mocked(Sandbox.create).mockRejectedValue(new Error("E2B allocation failed"));
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "turn_starting", startedAt: 100 } as never);
    vi.mocked(isTurnCancellationRequested).mockResolvedValue(false);
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never);

    await (service as unknown as { runBuildTurnTask: (params: Record<string, unknown>) => Promise<void> }).runBuildTurnTask({
      runtimeSessionId: "runtime_starting",
      turnId: "turn_starting",
      session: null,
      message: "Build a dashboard",
      restoreFromSid: null,
      env: {
        E2B_API_KEY: "test-key",
        E2B_TEMPLATE_ID: "test-template",
        ANTHROPIC_AUTH_TOKEN: "test-token",
        ANTHROPIC_BASE_URL: "https://example.test",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "test-model",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "test-model",
      },
      useHarness: true,
      buildSessionId: "build_1",
      attachments: [],
      history: [],
    });

    const callsAfterCreateFailure = vi.mocked(isTurnCancellationRequested).mock.calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(isTurnCancellationRequested).toHaveBeenCalledTimes(callsAfterCreateFailure);
    expect(endTurn).toHaveBeenCalledWith(
      "runtime_starting",
      expect.objectContaining({
        error: "STUDIO_RUN_FAILED",
        status: "failed",
        summary: expect.stringContaining("build environment stopped"),
        turnId: "turn_starting",
      })
    );
  });

  it("marks the active durable Studio execution cancelled before returning success", async () => {
    const cancel = vi.fn().mockResolvedValue({ disposition: "cancelled", checkpoint: null });
    vi.mocked(Sandbox.connect).mockResolvedValue({ commands: { run: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }) } } as never);
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "turn_7" } as never);
    vi.mocked(isTurnCancellationRequested).mockResolvedValue(false);
    const service = createStudioServices(
      {} as never,
      { get: vi.fn().mockReturnValue("test") } as never,
      {} as never,
      { cancel } as never,
      { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never
    );
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "app_1",
      sessionId: "runtime_1",
      buildSessionId: "build_1",
      session: { sessionId: "runtime_1", sandboxId: "sbx_1", workDir: "/home/user/app" },
    });

    await expect(service.cancelTurn("app_1")).resolves.toMatchObject({ ok: true, cancelled: true });

    expect(cancel).toHaveBeenCalledWith("studio:build_1:turn_7", "build_1");
  });

  it("reaps a settled Failed Redis turn instead of cooperative-cancelling it", async () => {
    const cancel = vi.fn();
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "t_zombie" } as never);
    vi.mocked(getLog).mockResolvedValue({ events: [{ data: { type: "turn_completed", turnId: "t_zombie", __turnEnd: true } }] } as never);
    const service = createStudioServices(
      {} as never,
      { get: vi.fn().mockReturnValue("test") } as never,
      {} as never,
      { cancel, getTerminalOutcome: vi.fn().mockResolvedValue("failed") } as never,
      { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never
    );
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "146f65fe3464",
      sessionId: "s_7292aa1ab42801d3",
      buildSessionId: "146f65fe3464",
      session: { sessionId: "s_7292aa1ab42801d3", sandboxId: "sbx_1", workDir: "/home/user/app" },
    });

    await expect(service.cancelTurn("146f65fe3464")).resolves.toMatchObject({
      ok: true,
      cancelled: false,
      reaped: true,
      turnId: "t_zombie",
    });

    expect(endTurn).toHaveBeenCalledWith("s_7292aa1ab42801d3", expect.objectContaining({ turnId: "t_zombie", status: "failed" }));
    expect(cancel).not.toHaveBeenCalled();
    expect(requestTurnCancellation).not.toHaveBeenCalled();
  });

  it("does not publish cancelling, kill the sandbox, or report success when completion owns FINALIZING", async () => {
    const commandsRun = vi.fn();
    const cancel = vi.fn().mockResolvedValue({ disposition: "finalization-owned" });
    vi.mocked(Sandbox.connect).mockResolvedValue({ commands: { run: commandsRun } } as never);
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "turn_finalizing" } as never);
    vi.mocked(isTurnCancellationRequested).mockResolvedValue(false);
    const service = createStudioServices(
      {} as never,
      { get: vi.fn().mockReturnValue("test") } as never,
      {} as never,
      { cancel } as never,
      { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never
    );
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "app_1",
      sessionId: "runtime_1",
      buildSessionId: "build_1",
      session: { sessionId: "runtime_1", sandboxId: "sbx_1", workDir: "/home/user/app" },
    });

    await expect(service.cancelTurn("app_1")).resolves.toEqual({
      ok: true,
      cancelled: false,
      reason: "no active or completed turn",
      turnId: "turn_finalizing",
    });

    expect(cancel).toHaveBeenCalledWith("studio:build_1:turn_finalizing", "build_1");
    expect(requestTurnCancellation).not.toHaveBeenCalled();
    expect(Sandbox.connect).not.toHaveBeenCalled();
    expect(commandsRun).not.toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("makes repeated cancellation idempotent and targets the harness process", async () => {
    const commandsRun = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    vi.mocked(Sandbox.connect).mockResolvedValue({ commands: { run: commandsRun } } as never);
    vi.mocked(getActiveTurn).mockResolvedValue({ turnId: "turn_1" } as never);
    vi.mocked(isTurnCancellationRequested).mockResolvedValueOnce(false).mockResolvedValue(true);

    const service = createStudioServices(
      {} as never,
      { get: vi.fn().mockReturnValue("test") } as never,
      {} as never,
      {} as never,
      { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never
    );
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "app_1",
      sessionId: "runtime_1",
      session: { sessionId: "runtime_1", sandboxId: "sbx_1", workDir: "/home/user/app" },
    });

    const first = await service.cancelTurn("app_1");
    const second = await service.cancelTurn("app_1");

    expect(first).toEqual(second);
    expect(requestTurnCancellation).toHaveBeenCalledTimes(1);
    expect(commandsRun).toHaveBeenCalledTimes(1);
    expect(publishEvent).toHaveBeenCalledTimes(1);
    const command = commandsRun.mock.calls[0]?.[0] as string;
    expect(command).toContain("[h]arness");
    expect(command).not.toContain("hareness");
  });
});
