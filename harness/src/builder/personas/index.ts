/**
 * Persona Registry — V2 Builder (slim).
 *
 * These are internal capability profiles behind one openAtom identity.
 * The compatibility `roster` selects phases; it must never become a visible
 * team or multiple assistant identities in Studio.
 */

import type { AgentPersona } from "../../types";
import type { StudioResponseLanguage } from "../../studio/response-language";
import { CAPABILITY_MANIFESTS } from "../build-graph";
import { PLANNER } from "./planner";
import { DESIGNER } from "./designer";

export const PERSONA_REGISTRY: Record<string, AgentPersona> = {
  planner: PLANNER,
  designer: DESIGNER,
};

export function getPersona(key: string): AgentPersona | undefined {
  return PERSONA_REGISTRY[key];
}

/** Display labels are per turn. Never change the shared profile or its routing key. */
export function localizePersona(persona: AgentPersona, language: StudioResponseLanguage): AgentPersona {
  if (language === "English") return persona;
  return { ...persona, role: persona.phase === "design" ? "设计" : "规划" };
}

/**
 * Runtime contract check — keys match registry, every persona has the required
 * fields populated. Thrown at
 * orchestrator boot in dev mode. Exposed as a function (not auto-run) so
 * production doesn't pay the cost.
 */
export function validateRegistry(): void {
  const keys = Object.keys(PERSONA_REGISTRY);
  if (new Set(keys).size !== keys.length) {
    throw new Error(`PERSONA_REGISTRY has duplicate keys: ${keys.join(", ")}`);
  }
  for (const [key, persona] of Object.entries(PERSONA_REGISTRY)) {
    if (persona.key !== key) {
      throw new Error(`persona ${key}: persona.key mismatch (${persona.key})`);
    }
    if (!persona.name) throw new Error(`persona ${key}: missing name`);
    if (!persona.role) throw new Error(`persona ${key}: missing role`);
    if (!persona.initial || persona.initial.length !== 1) {
      throw new Error(`persona ${key}: initial must be exactly 1 character`);
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(persona.color)) {
      throw new Error(`persona ${key}: color must be #RRGGBB`);
    }
    if (persona.name !== "openAtom") throw new Error(`persona ${key}: product identity must be openAtom`);
    if (persona.visibility !== "internal") throw new Error(`persona ${key}: visibility must be internal`);
    if (!persona.phase) throw new Error(`persona ${key}: missing phase`);
    if (!persona.outputContract) throw new Error(`persona ${key}: missing outputContract`);
    const manifest = CAPABILITY_MANIFESTS[key as keyof typeof CAPABILITY_MANIFESTS];
    if (!manifest) throw new Error(`persona ${key}: missing capability manifest`);
    if (!manifest.produces.some((contract) => contract.id === persona.outputContract)) {
      throw new Error(`persona ${key}: outputContract is not declared by capability manifest`);
    }
    if (!persona.capabilities.length) throw new Error(`persona ${key}: must declare capabilities`);
    if (!persona.systemPrompt || persona.systemPrompt.length < 200) {
      throw new Error(`persona ${key}: systemPrompt must be ≥ 200 chars`);
    }
    if (!persona.scenarios || persona.scenarios.length < 1) {
      throw new Error(`persona ${key}: must declare at least one scenario tag`);
    }
  }
}

export { PLANNER, DESIGNER };
