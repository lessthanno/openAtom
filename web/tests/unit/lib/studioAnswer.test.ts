import { describe, it, expect } from "vitest";
import { isPlanWaiting, recordAcceptedStudioAnswer } from "@/lib/studioAnswer";
import { restoreStudioPendingInteraction } from "@/lib/studioSendState";
import type { ChatMessage } from "@/lib/types";

const lead = { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#222" };
const history: ChatMessage[] = [
  {
    role: "assistant",
    agent: lead,
    content: "Planning",
    questions: [{ id: "audience", q: "Who is this for?", type: "text" }],
    answers: { audience: "Birders" },
    planDraft: { summary: "Field log", status: "awaiting_approval", requestId: "p1" },
  },
];
describe("Studio plan revision", () => {
  it("keeps the original answers when a plan is revised or approved", () => {
    const revised = recordAcceptedStudioAnswer(history, "lead", "p1", { __plan_action: "revise", __plan_feedback: "Add a map" });
    expect(revised).toBe(history);
    const approved = recordAcceptedStudioAnswer(revised, "lead", "p1", { __plan_action: "approve" });
    expect(approved[0]?.answers).toEqual({ audience: "Birders" });
    expect(approved[0]?.planDraft?.status).toBe("approved");
    expect(history[0]?.planDraft?.status).toBe("awaiting_approval");
  });
  it("ignores late approval of an older plan", () => {
    expect(recordAcceptedStudioAnswer(history, "lead", "old", { __plan_action: "approve" })).toBe(history);
  });
  it("restores the server request id even for identical plan text", () => {
    const restored = restoreStudioPendingInteraction(history, {
      agentKey: "lead",
      requestId: "p2",
      questions: [{ id: "__plan__", q: "Field log", type: "text" }],
    });
    expect(restored[0]?.planDraft?.requestId).toBe("p2");
    expect(restored[0]?.answers).toEqual(history[0]?.answers);
  });
  it("locks while sending or waiting for the next plan and unlocks after rejection or a new SSE request", () => {
    expect(isPlanWaiting("p1", "p1", true)).toBe(true);
    expect(isPlanWaiting(undefined, null, true)).toBe(true);
    expect(isPlanWaiting("p1", null, true)).toBe(false);
    expect(isPlanWaiting("p2", "p1", true)).toBe(false);
  });
  it("records the clarification even if SSE delivered a draft before the answer response", () => {
    const result = recordAcceptedStudioAnswer(history, "lead", "q1", { audience: "Experts" });
    expect(result[0]?.answers).toEqual({ audience: "Experts" });
    expect(result[0]?.planDraft?.requestId).toBe("p1");
  });
});
