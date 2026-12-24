import { describe, expect, it } from "vitest";

import { fallbackPlan, parseBuildPlan, parsePlannerResponse } from "@/builder/build-plan";

describe("parseBuildPlan", () => {
  it("parses a valid bare-JSON plan", () => {
    const raw = JSON.stringify({
      intent: "Build a chat helper",
      productType: "agent",
      roster: [{ personaKey: "planner", mission: "Pick the team" }],
    });

    const plan = parseBuildPlan(raw);
    expect(plan).not.toBeNull();
    expect(plan?.productType).toBe("agent");
    expect(plan?.roster).toHaveLength(1);
    expect(plan?.roster[0]?.personaKey).toBe("planner");
    expect(plan?.changeMode).toBe("create");
    expect(plan?.constraints).toEqual([]);
    expect(plan?.acceptanceCriteria).toEqual([]);
  });

  it("extracts JSON from markdown fences with surrounding prose", () => {
    const raw = `Here is the plan:\n\n\`\`\`json\n${JSON.stringify({
      intent: "Build a dashboard",
      productType: "web",
      roster: [
        { personaKey: "planner", mission: "Pick the team" },
        { personaKey: "designer", mission: "Set visual direction" },
      ],
    })}\n\`\`\`\n\nDone.`;

    const plan = parseBuildPlan(raw);
    expect(plan).not.toBeNull();
    expect(plan?.productType).toBe("web");
    expect(plan?.roster).toHaveLength(2);
  });

  it("normalizes productType aliases like 'app' → 'web'", () => {
    const raw = JSON.stringify({
      intent: "Build something",
      productType: "app",
      roster: [{ personaKey: "planner", mission: "Pick the team" }],
    });

    const plan = parseBuildPlan(raw);
    expect(plan?.productType).toBe("web");
  });

  it("returns null on unparseable JSON", () => {
    expect(parseBuildPlan("not json at all")).toBeNull();
    expect(parseBuildPlan("{ broken json: ")).toBeNull();
  });

  it("returns null when roster exceeds the six-capability bound", () => {
    const raw = JSON.stringify({
      intent: "Too much",
      productType: "web",
      roster: [
        { personaKey: "planner", mission: "Pick the team" },
        { personaKey: "designer", mission: "Set visual direction" },
        { personaKey: "frontend", mission: "Build UI" },
        { personaKey: "backend-data", mission: "Build data" },
        { personaKey: "integrator", mission: "Integrate" },
        { personaKey: "verifier", mission: "Verify" },
        { personaKey: "designer", mission: "Second designer slot" },
      ],
    });

    expect(parseBuildPlan(raw)).toBeNull();
  });

  it("rejects retired keys or a roster without planner first", () => {
    const retired = JSON.stringify({
      intent: "Build it",
      productType: "web",
      roster: [
        { personaKey: "planner", mission: "Plan" },
        { personaKey: "eng", mission: "Implement" },
      ],
    });
    const designerOnly = JSON.stringify({
      intent: "Design it",
      productType: "web",
      roster: [{ personaKey: "designer", mission: "Design" }],
    });

    expect(parseBuildPlan(retired)).toBeNull();
    expect(parseBuildPlan(designerOnly)).toBeNull();
  });

  it("accepts the complete internal capability roster", () => {
    const raw = JSON.stringify({
      intent: "Build it",
      productType: "web",
      roster: [
        { personaKey: "planner", mission: "Plan" },
        { personaKey: "designer", mission: "Design" },
        { personaKey: "frontend", mission: "Build UI" },
        { personaKey: "backend-data", mission: "Build data" },
        { personaKey: "integrator", mission: "Integrate" },
        { personaKey: "verifier", mission: "Verify" },
      ],
    });

    expect(parseBuildPlan(raw)?.roster.map((step) => step.personaKey)).toEqual(["planner", "designer", "frontend", "backend-data", "integrator", "verifier"]);
  });

  it("preserves an executable planning contract", () => {
    const raw = JSON.stringify({
      intent: "Improve the dashboard",
      productType: "web",
      changeMode: "iterate",
      roster: [
        { personaKey: "planner", mission: "Define the requested delta" },
        { personaKey: "designer", mission: "Define interface behavior" },
      ],
      constraints: ["Preserve existing navigation"],
      acceptanceCriteria: ["The dashboard works at 390px", "The production build passes"],
      riskFlags: ["Existing responsive behavior may regress"],
    });

    const plan = parseBuildPlan(raw);
    expect(plan).toMatchObject({
      changeMode: "iterate",
      constraints: ["Preserve existing navigation"],
      acceptanceCriteria: ["The dashboard works at 390px", "The production build passes"],
      riskFlags: ["Existing responsive behavior may regress"],
    });
  });
});

describe("parsePlannerResponse", () => {
  it("returns kind:'plan' for a valid roster JSON", () => {
    const raw = JSON.stringify({
      intent: "Build it",
      productType: "agent",
      roster: [{ personaKey: "planner", mission: "Pick the team" }],
    });

    const result = parsePlannerResponse(raw);
    expect(result.kind).toBe("plan");
    if (result.kind === "plan") {
      expect(result.plan.intent).toBe("Build it");
    }
  });

  it("returns kind:'ask' for a clarify request", () => {
    const raw = JSON.stringify({
      kind: "ask",
      reason: "Need to know product surface",
      questions: [
        {
          id: "q1",
          q: "Is this a chat tool or a website?",
          type: "choice",
          options: ["chat", "website"],
        },
      ],
    });

    const result = parsePlannerResponse(raw);
    expect(result.kind).toBe("ask");
    if (result.kind === "ask") {
      expect(result.request.questions).toHaveLength(1);
      expect(result.request.questions[0]?.id).toBe("q1");
    }
  });

  it("rejects multiple clarification questions", () => {
    const raw = JSON.stringify({
      kind: "ask",
      reason: "Need more details",
      questions: [
        { id: "q1", q: "Which product surface?" },
        { id: "q2", q: "Which visual style?" },
      ],
    });

    expect(parsePlannerResponse(raw).kind).toBe("invalid");
  });

  it("returns kind:'invalid' for garbage input", () => {
    const result = parsePlannerResponse("totally not json");
    expect(result.kind).toBe("invalid");
    if (result.kind === "invalid") {
      expect(result.raw).toBe("totally not json");
    }
  });

  it("normalizes clarify question type via default('choice')", () => {
    const raw = JSON.stringify({
      kind: "ask",
      reason: "Need one detail",
      questions: [{ id: "q1", q: "Free-form? " }],
    });

    const result = parsePlannerResponse(raw);
    expect(result.kind).toBe("ask");
    if (result.kind === "ask") {
      expect(result.request.questions[0]?.type).toBe("choice");
    }
  });
});

describe("fallbackPlan", () => {
  it("produces planner-only roster for agent productType", () => {
    const plan = fallbackPlan("build me a tool", "agent", false);
    expect(plan.productType).toBe("agent");
    expect(plan.roster).toHaveLength(1);
    expect(plan.roster[0]?.personaKey).toBe("planner");
    expect(plan.intent).toBe("build me a tool");
    expect(plan.acceptanceCriteria).toHaveLength(2);
  });

  it("adds designer step when productType is web", () => {
    const plan = fallbackPlan("dashboard please", "web", false);
    expect(plan.productType).toBe("web");
    expect(plan.roster.map((s) => s.personaKey)).toEqual(["planner", "designer"]);
  });

  it("truncates very long input down to the intent 200-char cap", () => {
    const long = "x".repeat(500);
    const plan = fallbackPlan(long, "agent", false);
    expect(plan.intent.length).toBe(200);
  });
});
