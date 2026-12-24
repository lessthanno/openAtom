export interface PlannerPlanData {
  intent: string;
  rationale?: string;
  roster: Array<{
    personaKey: string;
    mission: string;
  }>;
}

export function parsePlannerPlanFile(content: string, filePath: string): PlannerPlanData | null {
  const trimmed = content.trim();
  const looksJsonFile = /\.json$/i.test(filePath);
  if (!trimmed || !looksJsonFile) return null;
  try {
    const parsed = JSON.parse(content) as {
      intent?: string;
      rationale?: string;
      roster?: Array<{ personaKey?: string; mission?: string }>;
    };
    const roster = Array.isArray(parsed.roster)
      ? parsed.roster
          .map((member) => {
            if (!member || typeof member.personaKey !== "string" || typeof member.mission !== "string") {
              return null;
            }
            return {
              personaKey: member.personaKey.trim(),
              mission: member.mission.trim(),
            };
          })
          .filter((member): member is PlannerPlanData["roster"][number] => member !== null)
      : [];
    const intent = typeof parsed.intent === "string" ? parsed.intent.trim() : "";
    const rationale = typeof parsed.rationale === "string" ? parsed.rationale.trim() : "";
    if (roster.length === 0 && !intent && !rationale) return null;
    return { intent, rationale, roster };
  } catch {
    return null;
  }
}
