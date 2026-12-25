import { describe, expect, it } from "vitest";

import {
  createStudioLifecycleState,
  deriveStudioLifecycleView,
  normalizeLegacyStudioProblems,
  reduceStudioLifecycle,
  retireStudioAttemptProblems,
  studioProblemFromApiFailure,
  studioProblemsFromHistory,
} from "@/lib/studioLifecycle";
import type { ChatMessage } from "@/lib/types";

describe("Studio lifecycle state", () => {
  it.each(["DAILY_LIMIT_REACHED", "SITE_DAILY_LIMIT_REACHED", "BUILD_QUEUE_FULL"])("handles admission retry for %s", code => {
    expect(studioProblemFromApiFailure({ code, message: "Limit" }).action).toBe(code === "BUILD_QUEUE_FULL" ? "retry-turn" : "none");
  });
  it("keeps Preview recovery failures off the Agent conversation", () => {
    const initial = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    const completed = reduceStudioLifecycle(initial, {
      type: "turn-terminal",
      turnId: "turn-1",
      status: "completed",
    });
    const previewFailed = reduceStudioLifecycle(completed, {
      type: "problem-raised",
      problem: {
        id: "preview:expired",
        code: "SANDBOX_EXPIRED",
        owner: "preview",
        surface: "preview",
        state: "active",
        action: "retry-preview",
        title: "Preview unavailable",
        message: "The Preview runtime expired.",
      },
    });

    const view = deriveStudioLifecycleView(previewFailed);
    expect(view.turnStatus).toBe("completed");
    expect(view.conversationProblem).toBeUndefined();
    expect(view.previewProblem?.code).toBe("SANDBOX_EXPIRED");
  });

  it("does not turn a transport disconnect into a durable failed turn", () => {
    const running = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    const reconnecting = reduceStudioLifecycle(running, {
      type: "stream-reconnecting",
      problem: {
        id: "transport:disconnect",
        code: "SSE_DISCONNECTED",
        owner: "transport",
        surface: "conversation",
        state: "active",
        action: "none",
        title: "Reconnecting",
        message: "Reconnecting to the current run.",
      },
    });

    expect(reconnecting.attempt.execution).toBe("running");
    expect(reconnecting.attempt.stream).toBe("reconnecting");
    expect(deriveStudioLifecycleView(reconnecting).turnStatus).toBe("running");
  });

  it("models awaiting-user as execution state without closing the SSE transport", () => {
    const running = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    const waiting = reduceStudioLifecycle(running, {
      type: "attempt-execution",
      execution: "awaiting-user",
      turnId: "turn-1",
    });

    expect(waiting.attempt.execution).toBe("awaiting-user");
    expect(waiting.attempt.stream).toBe("connecting");
    expect(deriveStudioLifecycleView(waiting).composerBusy).toBe(true);
  });

  it("makes cancellation terminal and ignores a late completion", () => {
    const running = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    const cancelled = reduceStudioLifecycle(running, { type: "turn-terminal", turnId: "turn-1", status: "cancelled" });
    const lateCompleted = reduceStudioLifecycle(cancelled, { type: "turn-terminal", turnId: "turn-1", status: "completed" });

    expect(lateCompleted.attempt.execution).toBe("cancelled");
    expect(deriveStudioLifecycleView(lateCompleted).turnStatus).toBe("cancelled");
  });

  it("applies cancelled immediately even when the event turnId does not match the attempt", () => {
    const posting = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-posting",
      attemptId: "attempt-1",
    });
    const cancelled = reduceStudioLifecycle(posting, { type: "turn-terminal", turnId: "cancelled:local", status: "cancelled" });

    expect(cancelled.attempt).toMatchObject({ request: "draft", execution: "cancelled", stream: "terminal", turnId: "cancelled:local" });
    expect(deriveStudioLifecycleView(cancelled).composerBusy).toBe(false);
  });

  it("does not revive a cancelled attempt from a different stale activeTurnId", () => {
    let state = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    state = reduceStudioLifecycle(state, { type: "turn-terminal", turnId: "cancelled:local", status: "cancelled" });
    state = reduceStudioLifecycle(state, { type: "runtime-turn-synced", activeTurnId: "turn-1", cancellingTurnId: null });

    expect(state.attempt.execution).toBe("cancelled");
    expect(state.attempt.request).toBe("draft");
    expect(deriveStudioLifecycleView(state).composerBusy).toBe(false);
  });

  it("settles cancelling when the authoritative runtime has no active turn", () => {
    let state = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    state = reduceStudioLifecycle(state, { type: "turn-cancelling", turnId: "turn-1" });
    state = reduceStudioLifecycle(state, { type: "runtime-turn-synced", activeTurnId: null, cancellingTurnId: null });

    expect(state.attempt).toMatchObject({ turnId: "turn-1", execution: "cancelled", stream: "terminal" });
    expect(deriveStudioLifecycleView(state).composerBusy).toBe(false);
  });

  it("does not resurrect a terminally cancelled turn from a stale runtime response", () => {
    let state = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    state = reduceStudioLifecycle(state, { type: "turn-terminal", turnId: "turn-1", status: "cancelled" });
    state = reduceStudioLifecycle(state, { type: "runtime-turn-synced", activeTurnId: "turn-1", cancellingTurnId: null });

    expect(state.attempt.execution).toBe("cancelled");
    expect(state.attempt.stream).toBe("terminal");
  });

  it("does not adopt a stale active turn while a new instruction is posting", () => {
    let state = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    state = reduceStudioLifecycle(state, { type: "turn-terminal", turnId: "turn-1", status: "cancelled" });
    state = reduceStudioLifecycle(state, { type: "attempt-posting", attemptId: "attempt-2" });
    state = reduceStudioLifecycle(state, { type: "runtime-turn-synced", activeTurnId: "turn-1", cancellingTurnId: null });

    expect(state.attempt.request).toBe("posting");
    expect(state.attempt.execution).toBe("queued");
    expect(state.attempt.turnId).toBeUndefined();
  });

  it.each(["completed", "failed"] as const)("does not resurrect a terminally %s turn from a stale runtime response", (status) => {
    let state = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    state = reduceStudioLifecycle(state, { type: "turn-terminal", turnId: "turn-1", status });
    state = reduceStudioLifecycle(state, { type: "runtime-turn-synced", activeTurnId: "turn-1", cancellingTurnId: null });

    expect(state.attempt.execution).toBe(status);
    expect(state.attempt.stream).toBe("terminal");
  });

  it("adopts a newer active turn without inheriting the previous turn cancellation", () => {
    let state = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "attempt-accepted",
      attemptId: "attempt-1",
      turnId: "turn-1",
    });
    state = reduceStudioLifecycle(state, { type: "turn-cancelling", turnId: "turn-1" });
    state = reduceStudioLifecycle(state, { type: "runtime-turn-synced", activeTurnId: "turn-2", cancellingTurnId: "turn-1" });

    expect(state.attempt).toMatchObject({ turnId: "turn-2", request: "accepted", execution: "running", stream: "connecting" });
    expect(deriveStudioLifecycleView(state).composerBusy).toBe(true);
  });

  it("adopts cancelling only when the cancellation envelope matches the active turn", () => {
    const state = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "runtime-turn-synced",
      activeTurnId: "turn-2",
      cancellingTurnId: "turn-2",
    });

    expect(state.attempt).toMatchObject({ turnId: "turn-2", request: "accepted", execution: "cancelling", stream: "connecting" });
  });
});

describe("Studio problem history", () => {
  it("supersedes a failed attempt explicitly while preserving its SSE activity", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Build an agent" },
      {
        role: "assistant",
        content: "",
        turnId: "turn-1",
        turnStatus: "failed",
        activityEvents: [{ id: "tool-1", kind: "tool", name: "Bash", state: "error" }],
        problem: {
          id: "agent:turn-1",
          code: "AGENT_TERMINAL",
          kind: "studio-error",
          owner: "agent",
          surface: "conversation",
          state: "active",
          action: "retry-turn",
          title: "Build interrupted",
          message: "Retry the run.",
          turnId: "turn-1",
        },
      },
    ];

    const next = retireStudioAttemptProblems(history, { turnId: "turn-1", reason: "retry-accepted" });
    expect(next[1]?.problem?.state).toBe("superseded");
    expect(next[1]?.turnStatus).toBe("failed");
    expect(next[1]?.activityEvents).toEqual(history[1]?.activityEvents);
  });

  it("normalizes a legacy action card once instead of scanning later messages at render time", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Build an agent" },
      {
        role: "assistant",
        content: "Provider unavailable",
        problem: { kind: "studio-error", title: "Build interrupted", message: "Try again." },
      },
      { role: "assistant", content: "Recovered and completed.", turnId: "turn-2", turnStatus: "completed" },
    ];

    const normalized = normalizeLegacyStudioProblems(history);
    expect(normalized[1]?.problem).toMatchObject({ owner: "agent", surface: "conversation", state: "superseded", action: "retry-turn" });
  });

  it("keeps the latest legacy failed card active after refresh", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Add ETH", turnId: "turn-1" },
      {
        role: "assistant",
        content: "",
        turnId: "turn-1",
        turnStatus: "failed",
        problem: { kind: "studio-error", title: "Build interrupted", message: "Try again." },
      },
    ];

    const normalized = normalizeLegacyStudioProblems(history);

    expect(normalized[1]?.problem).toMatchObject({
      id: "legacy:agent:turn-1",
      state: "active",
      action: "retry-turn",
      turnId: "turn-1",
    });
  });

  it("retires an id-less failed card by turn when Retry is accepted", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Add ETH", turnId: "turn-1" },
      {
        role: "assistant",
        content: "",
        turnId: "turn-1",
        turnStatus: "failed",
        problem: { kind: "studio-error", title: "Build interrupted", message: "Try again." },
      },
    ];

    const retired = retireStudioAttemptProblems(history, { turnId: "turn-1", reason: "retry-accepted" });

    expect(retired[1]?.problem).toMatchObject({ state: "superseded", action: "none" });
    expect(retired[1]?.turnStatus).toBe("failed");
  });

  it("lets a failed turn keep a live previous Preview without rewriting source-live", () => {
    const running = reduceStudioLifecycle(createStudioLifecycleState(), {
      type: "preview-state",
      preview: { runtime: "ready", document: "ready", verification: "passed", lastGoodUrl: "https://preview.example", disposition: "source-live" },
    });
    const failed = reduceStudioLifecycle(running, {
      type: "turn-terminal",
      turnId: "turn-1",
      status: "failed",
    });
    const previous = reduceStudioLifecycle(failed, {
      type: "preview-state",
      preview: { disposition: "previous-live" },
    });
    expect(deriveStudioLifecycleView(previous).previewDisposition).toBe("previous-live");
    expect(previous.preview.lastGoodUrl).toBe("https://preview.example");
  });
});
