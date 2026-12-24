import type { StudioConversationTurn } from "./studioConversationTurns";
export type AppVersion = {
  id: string;
  label: string;
  kind: "draft" | "restored" | "published";
  createdAt: string;
  turnId?: string | null;
  isCurrent: boolean;
  isLive: boolean;
  summary: string | null;
};
export const versionLabel = (v: AppVersion) => v.label.toUpperCase();

// New drafts carry an exact turn key. Only match older archives to equivalent
// prompts, never guess their positions from the number of messages.
export function placeVersions(versions: AppVersion[], turns: StudioConversationTurn[]) {
  const placed = new Map<number, AppVersion>();
  const rest: AppVersion[] = [];
  const normalize = (s?: string | null) => s?.trim().replace(/\s+/g, " ").slice(0, 160);
  for (const version of versions) {
    if (version.kind === "published") continue;
    let match = -1;
    if (version.kind === "draft")
      for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i];
        if (placed.has(i) || !turn.assistants.length) continue;
        if (
          version.turnId
            ? turn.assistants.some((a) => a.message.turnId === version.turnId) || turn.user?.turnId === version.turnId
            : !!version.summary &&
              normalize(turn.user?.content) === normalize(version.summary) &&
              !turn.assistants.some((a) => a.message.turnStatus && a.message.turnStatus !== "completed")
        ) {
          match = i;
          break;
        }
      }
    if (match < 0) rest.unshift(version);
    else placed.set(match, version);
  }
  return { placed, rest };
}
