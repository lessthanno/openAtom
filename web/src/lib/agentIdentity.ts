import type { ChatMessage } from "@/lib/types";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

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

const ROLE_LABELS = new Map([
  ["Team lead", "团队负责人"], ["Lead", "负责人"], ["Engineer", "工程师"],
  ["Designer", "设计师"], ["Design", "设计"], ["Planner", "规划师"], ["Planning", "规划"],
  ["Backend", "后端工程师"], ["QA", "测试"], ["QA / Verifier", "验收"], ["PM", "产品经理"],
]);
const ENGLISH_ROLES = new Map([...ROLE_LABELS].map(([english, chinese]) => [chinese, english]));

/** Localize only known role captions. Names, mentions, and persona keys remain stable. */
export function studioRoleLabel(role: string, language: StudioUiLanguage = "en"): string {
  const trimmed = role.trim();
  return (language === "zh" ? ROLE_LABELS : ENGLISH_ROLES).get(trimmed) ?? trimmed;
}

function localizeVisibleRole(role: string, fallback: string): string {
  const trimmed = role.trim();
  if (!trimmed || trimmed === "Studio" || trimmed === "Coder") return fallback;
  return studioRoleLabel(trimmed);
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
