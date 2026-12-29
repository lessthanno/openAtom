import { studioProgressNote } from "../studioLivePhase";
import type { ChatMessage } from "@/lib/types";
import { type StudioActivityEvent, type StudioToolActivityEvent, type StudioProgressActivityEvent, type StudioUiLanguage } from "../studioActivityTimeline";

export type StudioToolKind = "read" | "search" | "edit" | "run" | "other";

export function classifyStudioToolKind(name: string): StudioToolKind {
  const normalizedName = name.trim().toLowerCase();
  if (/read|view|open/.test(normalizedName)) return "read";
  if (/glob|grep|search|find|list/.test(normalizedName)) return "search";
  if (/write|edit|patch|create|replace|delete/.test(normalizedName)) return "edit";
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

/** Identify background persistence separately from active tools. */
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

/** Each public explanation owns the tools that follow it. Only the latest
 * stage can still be active when a replay omits an earlier closing event. */
export function groupPublicActivity(events: StudioActivityEvent[], sanitize: (input: string) => string, language: StudioUiLanguage = "en"): {
  groups: StudioActivityGroup[];
  liveProgress: StudioProgressActivityEvent | null;
} {
  const groups: StudioActivityGroup[] = [];
  let liveProgress: StudioProgressActivityEvent | null = null;
  for (const event of events) {
    if (event.kind === "tool") {
      const group = groups[groups.length - 1];
      if (group) group.tools.push(event);
      else groups.push({ kind: "work", id: event.id, narration: null, tools: [event] });
      continue;
    }
    if (event.kind === "progress") {
      liveProgress = event.state === "running" ? event : null;
    }
    const content = event.kind === "progress" ? studioProgressNote(event, language) : sanitize(event.content).trim();
    if (!content) continue;
    groups.push({ kind: "work", id: event.id, narration: { kind: "text", id: event.id, content }, tools: [] });
  }
  return { groups, liveProgress };
}

export function summarizeStudioToolGroup(tools: StudioToolActivityEvent[], language: StudioUiLanguage): string {
  const counts: Record<StudioToolKind, number> = { read: 0, search: 0, edit: 0, run: 0, other: 0 };
  for (const tool of tools) {
    counts[classifyStudioToolKind(tool.name)] += 1;
  }
  const labels: Record<StudioToolKind, string> = language === "zh"
    ? { read: "读取", search: "搜索", edit: "修改", run: "运行", other: "操作" }
    : { read: "Read", search: "Search", edit: "Edit", run: "Run", other: "Action" };
  return (["read", "search", "edit", "run", "other"] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => `${labels[kind]} ${counts[kind]}`)
    .join(" · ");
}
