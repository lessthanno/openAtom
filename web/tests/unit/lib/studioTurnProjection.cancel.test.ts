import { describe, expect, it } from "vitest";
import { reconcileStudioTerminalHistory, projectStudioTurnCompletion } from "@/lib/studioTurnProjection";

describe("StudioTurnProjection", () => {
  it("seals a cancelled turn with a durable summary", () => {
    const next = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "",
        turnId: "turn-cancelled",
        activityEvents: [{ id: "tool-1", kind: "tool", name: "Edit", state: "running" }],
      },
      { status: "cancelled", durationMs: 12_000, summary: "This run was stopped. Saved work is preserved." }
    );

    expect(next).toMatchObject({
      turnStatus: "cancelled",
      contentFinalized: true,
      content: "This run was stopped. Saved work is preserved.",
      thinkingDurationMs: 12_000,
      problem: undefined,
      activityEvents: [{ id: "tool-1", state: "error" }],
    });
  });

  it("does not let a late failed terminal overwrite a cancelled turn", () => {
    const cancelled = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "Booting sandbox…",
        turnId: "turn-1",
        turnStatus: "cancelled",
        activityEvents: [{ id: "phase:creating-sandbox", kind: "text", content: "Booting sandbox…" }],
      },
      { status: "failed", error: "The run ended before this task finished." }
    );

    expect(cancelled.turnStatus).toBe("cancelled");
    expect(cancelled.activityEvents).toEqual([{ id: "phase:creating-sandbox", kind: "text", content: "Booting sandbox…" }]);
    expect(cancelled.problem).toBeUndefined();
  });

  it("does not persist live phase snapshots as cancelled timeline chrome", () => {
    const cancelled = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "",
        turnId: "turn-1",
        activityEvents: [{ id: "phase:creating-sandbox", kind: "text", content: "Booting sandbox…" }],
      },
      { status: "cancelled", language: "zh" }
    );

    expect(cancelled.turnStatus).toBe("cancelled");
    expect(cancelled.activityEvents).toEqual([]);
    expect(cancelled.content).toBe("This run was stopped. The full activity history and saved work are preserved.");
  });

  it("fills empty cancelled history so refresh does not revive chrome", () => {
    const reconciled = reconcileStudioTerminalHistory([
      { role: "user", content: "新增SOL的价格" },
      {
        role: "assistant",
        content: "",
        turnStatus: "cancelled",
        activityEvents: [{ id: "phase:creating-sandbox", kind: "text", content: "Booting sandbox…" }],
      },
    ]);

    expect(reconciled[1]).toMatchObject({
      turnStatus: "cancelled",
      content: "This run was stopped. The full activity history and saved work are preserved.",
      activityEvents: [],
    });
  });
});
