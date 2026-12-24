import type { ChatMessage } from "@/lib/types";

export const PRODUCT_NAME = "openAtom";

// Older saved sessions carry the original product name.
function isProductName(name: string) {
  return ["atoms", PRODUCT_NAME.toLowerCase()].includes(name.trim().toLowerCase());
}

type StudioAgentIdentity = NonNullable<ChatMessage["agent"]>;

const VISIBLE_STUDIO_IDENTITIES: Record<string, Pick<StudioAgentIdentity, "name" | "role" | "initial" | "color">> = {
  lead: { name: "Mike", role: "Team lead", initial: "M", color: "#213fe0" },
  impl: { name: "Alex", role: "Engineer", initial: "A", color: "#c45c12" },
};

const LEGACY_VISIBLE_ROLES: Record<string, string> = {
  团队负责人: "Team lead",
  工程师: "Engineer",
  设计师: "Designer",
  验收: "QA / Verifier",
};

function localizeVisibleRole(role: string, fallback: string): string {
  const trimmed = role.trim();
  if (!trimmed || trimmed === "Studio" || trimmed === "Coder") return fallback;
  return LEGACY_VISIBLE_ROLES[trimmed] ?? trimmed;
}

/** Orchestration messages come from the product itself rather than one specialist. */
export function isProductIdentity(agent: Pick<StudioAgentIdentity, "key" | "name">): boolean {
  return agent.key === "studio-system" || isProductName(agent.name);
}

export function resolveVisibleStudioIdentity<T extends StudioAgentIdentity>(agent: T): T {
  const visible = VISIBLE_STUDIO_IDENTITIES[agent.key];
  if (!visible) return agent;
  return {
    ...agent,
    name: agent.name.trim() && !isProductName(agent.name) && agent.name !== "Implementation" ? agent.name : visible.name,
    role: localizeVisibleRole(agent.role, visible.role),
    initial: agent.initial.trim() && agent.initial !== "X" && agent.initial !== "⚙" ? agent.initial : visible.initial,
    color: agent.color.trim() || visible.color,
  };
}

/** Keeps persona keys and roles for orchestration while showing one product name. */
export function canonicalizeProductIdentity<T extends StudioAgentIdentity>(agent: T): T {
  const visible = resolveVisibleStudioIdentity(agent);
  return isProductIdentity(visible) ? { ...visible, name: PRODUCT_NAME, initial: "o" } : visible;
}
