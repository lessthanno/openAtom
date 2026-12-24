import { describe, expect, it } from "vitest";
import type { Decision } from "@atoms-demo/decision-primitive";
import { buildAnswerPayload } from "@/lib/decision-answer-payload";

describe("buildAnswerPayload", () => {
  it("extracts options from ChooseDecision + carries requestId", () => {
    const d: Decision = {
      type: "choose",
      id: "d1",
      prompt: "Pick one",
      options: [{ value: "a", label: "A" }],
      multi: false,
    };
    expect(buildAnswerPayload(d, "d1", "a", "r1")).toEqual({
      decisionId: "d1",
      question: "Pick one",
      options: [{ value: "a", label: "A" }],
      userChoice: "a",
      requestId: "r1",
    });
  });

  it("extracts items from ChecklistDecision; omits requestId when undefined", () => {
    const d: Decision = {
      type: "checklist",
      id: "d2",
      prompt: "Check all",
      items: [{ id: "i1", label: "L1" }],
    };
    const p = buildAnswerPayload(d, "d2", ["i1"]);
    expect(p.options).toEqual([{ id: "i1", label: "L1" }]);
    expect(p).not.toHaveProperty("requestId");
  });

  it("nulls options for AskDecision", () => {
    const d: Decision = { type: "ask", id: "d3", prompt: "Enter name" };
    const p = buildAnswerPayload(d, "d3", "Alice");
    expect(p.options).toBeNull();
    expect(p.userChoice).toBe("Alice");
    expect(p.question).toBe("Enter name");
  });

  it("nulls options for BlockerDecision", () => {
    const d: Decision = {
      type: "blocker",
      id: "d4",
      prompt: "Cannot proceed",
      severity: "error",
    };
    const p = buildAnswerPayload(d, "d4", true);
    expect(p.options).toBeNull();
  });

  it("falls back gracefully when decision missing (e.g. SSE echo lost)", () => {
    const p = buildAnswerPayload(null, "d-orphan", "x");
    expect(p.question).toBe("");
    expect(p.options).toBeNull();
    expect(p.decisionId).toBe("d-orphan");
  });
});
