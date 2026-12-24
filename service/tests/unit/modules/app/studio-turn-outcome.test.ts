import { describe, expect, it, vi } from "vitest";

import {
  settleStudioTurn,
  shouldPublishStudioTurnLiveEvent,
  toStudioTerminalPublicEvent,
  type StudioTurnInternalOutcome,
} from "@/modules/app/studio-turn-outcome";

function context(turnId: string) {
  return {
    turnId,
    diagnosticId: `diag_${turnId}`,
    startedAt: "2026-08-30T00:00:00.000Z",
    endedAt: "2026-08-30T00:01:00.000Z",
    durationMs: 60_000,
    source: { kind: "none" as const, reason: "missing" as const },
    runtimeGeneration: 1,
    lifecycleRevision: 1,
    preview: "unavailable" as const,
    llmCalls: [{ reqId: "req_1", llmCallId: "llm_1" }],
  };
}

describe("settleStudioTurn", () => {
  it("settles completed, failed, and cancelled outcomes once and persists before publish", async () => {
    const order: string[] = [];
    const settled = new Set<string>();
    const ports = {
      persistOutcome: vi.fn(async (outcome) => {
        order.push(`persist:${outcome.turnId}`);
        settled.add(outcome.turnId);
      }),
      updateSession: vi.fn(async () => {
        order.push("session");
      }),
      incrementTurnOnce: vi.fn(async () => {
        order.push("increment");
      }),
      publishTerminal: vi.fn(async () => {
        order.push("publish");
      }),
      releaseResources: vi.fn(async () => {
        order.push("release");
      }),
      logOutcome: vi.fn(),
      hasSettled: async (turnId: string) => settled.has(turnId),
    };

    const failed: StudioTurnInternalOutcome = {
      kind: "failed",
      stage: "implementation",
      code: "STUDIO_RUN_FAILED",
      cause: new Error("secret stack"),
      summary: "This run failed.",
      retryable: true,
      context: context("turn-1"),
    };

    await settleStudioTurn(failed, ports);
    await settleStudioTurn(failed, ports);

    expect(ports.persistOutcome).toHaveBeenCalledTimes(1);
    expect(ports.incrementTurnOnce).toHaveBeenCalledTimes(1);
    expect(ports.publishTerminal).toHaveBeenCalledTimes(2);
    expect(order.slice(0, 2)).toEqual(["persist:turn-1", "session"]);
    expect(JSON.stringify(ports.publishTerminal.mock.calls[0]?.[0])).not.toContain("secret stack");
    expect(toStudioTerminalPublicEvent(failed).llmCallIds).toEqual(["llm_1"]);
  });

  it("refuses to publish live error frames as Studio terminals", () => {
    expect(shouldPublishStudioTurnLiveEvent({ type: "turn_completed", error: "QUOTA_INSUFFICIENT" })).toBe(true);
    expect(shouldPublishStudioTurnLiveEvent({ error: "QUOTA_INSUFFICIENT" })).toBe(false);
    expect(shouldPublishStudioTurnLiveEvent({ error: "MODEL_PROVIDER_UNAVAILABLE", message: "retry" })).toBe(false);
    expect(shouldPublishStudioTurnLiveEvent({ phase: "starting-preview" })).toBe(true);
  });

  it("logs cleanup failure without creating a second terminal", async () => {
    const ports = {
      persistOutcome: vi.fn(async () => undefined),
      updateSession: vi.fn(async () => undefined),
      incrementTurnOnce: vi.fn(async () => undefined),
      publishTerminal: vi.fn(async () => undefined),
      releaseResources: vi.fn(async () => {
        throw new Error("cleanup exploded");
      }),
      logOutcome: vi.fn(),
    };
    const completed: StudioTurnInternalOutcome = {
      kind: "completed",
      stage: "finalization",
      summary: "Done.",
      context: context("turn-2"),
    };
    await settleStudioTurn(completed, ports);
    expect(ports.publishTerminal).toHaveBeenCalledTimes(1);
    expect(ports.logOutcome).toHaveBeenCalledTimes(2);
  });
});
