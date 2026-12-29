import { studioRoleLabel } from "@/lib/agentIdentity";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

export function plannerPersonaLabel(personaKey: string, language: StudioUiLanguage = "en"): string {
  switch (personaKey.trim().toLowerCase()) {
    case "planner":
      return studioRoleLabel("Planner", language);
    case "backend":
      return studioRoleLabel("Backend", language);
    case "eng":
      return studioRoleLabel("Engineer", language);
    case "qa":
      return studioRoleLabel("QA", language);
    case "pm":
      return studioRoleLabel("PM", language);
    default:
      return personaKey;
  }
}

export function plannerPersonaInitial(personaKey: string): string {
  const key = personaKey.trim();
  if (!key) return "?";
  return key.slice(0, 1).toUpperCase();
}

// Role-specific palette — data constants, not design-system tokens

export function plannerPersonaTheme(personaKey: string): {
  avatarBg: string;
  avatarFg: string;
} {
  switch (personaKey.trim().toLowerCase()) {
    case "planner":
      return { avatarBg: "#FF7A1A", avatarFg: "#FFFFFF" };
    case "backend":
      return { avatarBg: "#4F46E5", avatarFg: "#FFFFFF" };
    case "eng":
      return { avatarBg: "#0284C7", avatarFg: "#FFFFFF" };
    case "qa":
      return { avatarBg: "#16A34A", avatarFg: "#FFFFFF" };
    case "pm":
      return { avatarBg: "#DB2777", avatarFg: "#FFFFFF" };
    default:
      return { avatarBg: "#4B5563", avatarFg: "#FFFFFF" };
  }
}
