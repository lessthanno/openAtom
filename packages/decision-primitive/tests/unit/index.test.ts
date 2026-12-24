import { describe, expect, it } from "vitest";

import { AskDecision, BlockerDecision, ChecklistDecision, ChooseDecision, Decision } from "@/index";

describe("AskDecision", () => {
  it("parses minimal valid ask", () => {
    const parsed = AskDecision.parse({
      type: "ask",
      id: "ask-1",
      prompt: "What's your name?",
    });
    expect(parsed.type).toBe("ask");
    expect(parsed.placeholder).toBeUndefined();
  });

  it("parses ask with optional placeholder", () => {
    const parsed = AskDecision.parse({
      type: "ask",
      id: "ask-2",
      prompt: "Email?",
      placeholder: "you@example.com",
    });
    expect(parsed.placeholder).toBe("you@example.com");
  });

  it("rejects ask with wrong literal type", () => {
    expect(() => AskDecision.parse({ type: "input", id: "x", prompt: "p" })).toThrow();
  });
});

describe("ChooseDecision", () => {
  it("parses single-select choose with default multi=false", () => {
    const parsed = ChooseDecision.parse({
      type: "choose",
      id: "c1",
      prompt: "Pick one",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    });
    expect(parsed.multi).toBe(false);
    expect(parsed.options).toHaveLength(2);
  });

  it("parses multi-select choose when multi=true", () => {
    const parsed = ChooseDecision.parse({
      type: "choose",
      id: "c2",
      prompt: "Pick many",
      options: [{ value: "x", label: "X" }],
      multi: true,
    });
    expect(parsed.multi).toBe(true);
  });

  it("rejects choose with malformed option (missing label)", () => {
    expect(() =>
      ChooseDecision.parse({
        type: "choose",
        id: "c3",
        prompt: "p",
        options: [{ value: "a" }],
      })
    ).toThrow();
  });
});

describe("ChecklistDecision", () => {
  it("parses checklist with items", () => {
    const parsed = ChecklistDecision.parse({
      type: "checklist",
      id: "cl1",
      prompt: "Pre-flight",
      items: [
        { id: "i1", label: "Check engine" },
        { id: "i2", label: "Check fuel" },
      ],
    });
    expect(parsed.items).toHaveLength(2);
  });

  it("parses checklist with empty items array", () => {
    const parsed = ChecklistDecision.parse({
      type: "checklist",
      id: "cl2",
      prompt: "Empty",
      items: [],
    });
    expect(parsed.items).toEqual([]);
  });

  it("rejects checklist when items is not an array", () => {
    expect(() =>
      ChecklistDecision.parse({
        type: "checklist",
        id: "cl3",
        prompt: "p",
        items: "not-array",
      })
    ).toThrow();
  });
});

describe("BlockerDecision", () => {
  it("parses blocker with severity=info", () => {
    const parsed = BlockerDecision.parse({
      type: "blocker",
      id: "b1",
      prompt: "FYI",
      severity: "info",
    });
    expect(parsed.severity).toBe("info");
  });

  it("parses blocker with severity=error", () => {
    const parsed = BlockerDecision.parse({
      type: "blocker",
      id: "b2",
      prompt: "Halt",
      severity: "error",
    });
    expect(parsed.severity).toBe("error");
  });

  it("rejects blocker with invalid severity", () => {
    expect(() =>
      BlockerDecision.parse({
        type: "blocker",
        id: "b3",
        prompt: "p",
        severity: "critical",
      })
    ).toThrow();
  });
});

describe("Decision (discriminated union)", () => {
  it("narrows by type discriminator", () => {
    const raw: unknown = {
      type: "ask",
      id: "u1",
      prompt: "Q",
    };
    const parsed = Decision.parse(raw);
    if (parsed.type === "ask") {
      expect(parsed.prompt).toBe("Q");
    } else {
      throw new Error("expected ask kind");
    }
  });

  it("rejects unknown discriminator type", () => {
    expect(() => Decision.parse({ type: "mystery", id: "x", prompt: "p" })).toThrow();
  });
});
