import type { ChatMessage } from "@/lib/types";
import { type StudioActivityEvent, type StudioToolActivityEvent, type StudioProgressActivityEvent, type StudioUiLanguage } from "../studioActivityTimeline";

export type StudioToolKind = "read" | "search" | "edit" | "run" | "other";

export function classifyStudioToolKind(name: string): StudioToolKind {
  const normalizedName = name.trim().toLowerCase();
  if (/read|view|open/.test(normalizedName)) return "read";
  if (/glob|grep|search|find|list/.test(normalizedName)) return "search";
  if (/write|edit|patch|create|replace/.test(normalizedName)) return "edit";
  if (/bash|shell|exec|command|terminal|test|build/.test(normalizedName)) return "run";
  return "other";
}

export type StudioActivityWorkGroup = {
  kind: "work";
  id: string;
  narration: Extract<StudioActivityEvent, { kind: "text" }> | null;
  tools: StudioToolActivityEvent[];
};

export type StudioActivityGroup = StudioActivityWorkGroup;

/** Archive/persist after Preview is already usable. Never occupies the live
 * tail or composer — the user does not need to watch the save. */

export function isStudioBackgroundPersistProgress(event: StudioProgressActivityEvent | null | undefined): boolean {
  return event?.stage === "finalization-running";
}

export function isStudioBackgroundPersistActivity(events: StudioActivityEvent[] | undefined, toolCalls?: ChatMessage["toolCalls"]): boolean {
  if (events?.some((event) => event.kind === "tool" && event.state === "running") || toolCalls?.some((tool) => tool.state === "running")) {
    return false;
  }
  const liveProgress =
    [...(events ?? [])].reverse().find((event): event is StudioProgressActivityEvent => event.kind === "progress" && event.state === "running") ?? null;
  return isStudioBackgroundPersistProgress(liveProgress);
}

/** Project the public timeline from model-authored text and real tool rows.
 * Kernel `task_progress` stays on activityEvents for persist/composer only
 * and never becomes a timeline card or synthesized status sentence. */

export function projectStudioActivityTimeline(events: StudioActivityEvent[]): {
  groups: StudioActivityGroup[];
  liveProgress: StudioProgressActivityEvent | null;
} {
  const liveProgress =
    [...events]
      .reverse()
      .find(
        (event): event is StudioProgressActivityEvent => event.kind === "progress" && event.state === "running" && !isStudioBackgroundPersistProgress(event)
      ) ?? null;
  const rest = events.filter((event) => event.kind !== "progress");

  const groups: StudioActivityGroup[] = [];
  let pendingNarration: Extract<StudioActivityEvent, { kind: "text" }> | null = null;
  let pendingTools: StudioToolActivityEvent[] = [];

  const flushWork = () => {
    if (!pendingNarration && pendingTools.length === 0) return;
    groups.push({
      kind: "work",
      id: pendingNarration?.id ?? pendingTools[0]?.id ?? `work-${groups.length}`,
      narration: pendingNarration,
      tools: pendingTools,
    });
    pendingNarration = null;
    pendingTools = [];
  };

  for (const event of rest) {
    if (event.kind === "text") {
      flushWork();
      pendingNarration = event;
      continue;
    }
    pendingTools.push(event);
  }
  flushWork();
  return { groups, liveProgress };
}

export function summarizeStudioToolGroup(tools: StudioToolActivityEvent[], _language: StudioUiLanguage): string {
  const counts: Record<StudioToolKind, number> = { read: 0, search: 0, edit: 0, run: 0, other: 0 };
  for (const tool of tools) {
    counts[classifyStudioToolKind(tool.name)] += 1;
  }
  const labels: Record<StudioToolKind, string> = { read: "Read", search: "Search", edit: "Edit", run: "Run", other: "Action" };
  return (["read", "search", "edit", "run", "other"] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => `${labels[kind]} ${counts[kind]}`)
    .join(" · ");
}
