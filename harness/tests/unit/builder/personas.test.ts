import { describe, expect, it } from "vitest";

import { PERSONA_REGISTRY, PLANNER, validateRegistry } from "@/builder/personas";

describe("persona capability registry", () => {
  it("uses one openAtom product identity for every internal capability", () => {
    expect(() => validateRegistry()).not.toThrow();
    expect(Object.values(PERSONA_REGISTRY)).toHaveLength(2);
    expect(Object.values(PERSONA_REGISTRY).every((persona) => persona.name === "openAtom")).toBe(true);
    expect(Object.values(PERSONA_REGISTRY).every((persona) => persona.visibility === "internal")).toBe(true);
  });

  it("keeps the planner contract aligned with the executable registry", () => {
    expect(PLANNER.systemPrompt).toContain("backend-data");
    expect(PLANNER.systemPrompt).toContain("single-player game");
    expect(PLANNER.systemPrompt).toContain("stable execution order");
    expect(PLANNER.systemPrompt).toContain("acceptanceCriteria");
    expect(PLANNER.systemPrompt).not.toContain("[planner, researcher, eng, qa]");
    expect(PLANNER.systemPrompt).not.toContain('include personaKey "eng"');
  });
});
