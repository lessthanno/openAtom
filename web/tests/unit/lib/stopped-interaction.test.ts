import { describe, expect, it, vi } from "vitest";
import { normalizeRuntimeState, type StudioRuntimeState } from "@/lib/studioRuntimeState";
import { recoverInteraction, settlePendingInteraction } from "@/components/chat/workspace/interaction-recovery";
import { useCancelTurn } from "@/components/chat/workspace/use-cancel-turn";

const user = { role: "user" as const, content: "Build an app", turnId: "t1" };
const plan = normalizeRuntimeState({
  pendingQuestion: { requestId: "p1", agentKey: "lead", questions: [{ id: "__plan__", type: "text", q: "Plan" }] },
});
const lead = recoverInteraction("app", [user], plan, "t1").history.at(-1)!;

describe("pending interactions after Stop", () => {
  it("clears the live request and the immediate save before the next React render", async () => {
    const runtimeStateRef = { current: plan };
    const pendingRequestRef = { current: "p1" };
    const setRuntimeState = vi.fn();
    const persistCurrentSessionImmediately = vi.fn(() => runtimeStateRef.current);
    const state = {
      runtimeStateRef, pendingRequestRef, setRuntimeState, persistCurrentSessionImmediately,
      lifecycleRef: { current: { attempt: { execution: "awaiting-user", turnId: "t1" } } },
      activeTurnIdRef: { current: "t1" },
      historyRef: { current: [user, lead] },
    };
    // No session refs: exercise local stop and persistence without network.
    const stub = new Proxy(state, {
      get(target, key) {
        if (!(key in target)) Reflect.set(target, key, String(key).endsWith("Ref") ? { current: null } : vi.fn());
        return Reflect.get(target, key);
      },
    }) as unknown as Parameters<typeof useCancelTurn>[0];
    await useCancelTurn(stub).stopBuildTurn();
    expect(state.historyRef.current.at(-1)).toMatchObject({ turnStatus: "cancelled", planDraft: lead.planDraft });
    expect(pendingRequestRef.current).toBeNull();
    expect(persistCurrentSessionImmediately).toHaveReturnedWith({ ...plan, pendingQuestion: null });
    expect(setRuntimeState.mock.calls[0]![0](plan).pendingQuestion).toBeNull();
  });

  it.each(["cancelled", "completed", "failed"] as const)("does not revive an old plan after a %s turn", (turnStatus) => {
    const history = [user, { ...lead, turnStatus }];
    for (const active of [null, "t1"]) {
      const restored = recoverInteraction("app", history, plan, active);
      expect(restored.runtime.pendingQuestion).toBeNull();
      expect(restored.history).toEqual(history);
    }
  });

  it("does not fabricate a lead when the terminal owner is a separate message", () => {
    const terminal = { role: "assistant" as const, content: "Stopped", turnId: "t1", turnStatus: "cancelled" as const };
    const history = [user, terminal];
    const restored = recoverInteraction("app", history, plan, "t1");
    expect(restored.runtime.pendingQuestion).toBeNull();
    expect(restored.history).toHaveLength(2);
  });

  it("keeps a different active request even when retry reuses the prior user message", () => {
    const next = { ...plan, pendingQuestion: { ...plan.pendingQuestion!, requestId: "p2" } };
    const history = [user, { ...lead, turnStatus: "cancelled" as const }];
    const restored = recoverInteraction("app", history, next, "t2");
    expect(restored.runtime.pendingQuestion?.requestId).toBe("p2");
    expect(restored.history.at(-1)).toMatchObject({ turnId: "t2", planDraft: { requestId: "p2" } });
    expect(recoverInteraction("app", history, plan, "t2").runtime.pendingQuestion).toBeNull();
  });

  it("does not let a delayed state update clear a newer question", () => {
    const setRuntimeState = vi.fn();
    settlePendingInteraction({ pendingRequestRef: { current: "p1" }, runtimeStateRef: { current: plan }, setRuntimeState });
    const newer: StudioRuntimeState = { ...plan, pendingQuestion: { ...plan.pendingQuestion!, requestId: "p2" } };
    expect(setRuntimeState.mock.calls[0]![0](newer)).toBe(newer);
  });
});
