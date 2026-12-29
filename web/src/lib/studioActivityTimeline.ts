import { groupPublicActivity } from "./activity/group-tools";
import { joinStudioNarrationChunk } from "@/lib/studioStreamReplay";
import type { ChatMessage } from "@/lib/types";
import { sanitizeStudioActivityNarration, isCumulativeStudioProcessText, sanitizeStudioNarration } from "./activity/narration";
import { isStudioKernelProgressCopy } from "./activity/progress";

export type StudioActivityEvent = NonNullable<ChatMessage["activityEvents"]>[number];

export type StudioToolActivityEvent = Extract<StudioActivityEvent, { kind: "tool" }>;

export type StudioProgressActivityEvent = Extract<StudioActivityEvent, { kind: "progress" }>;

export type StudioUiLanguage = "zh" | "en";

export function appendStudioTextActivity(
  events: StudioActivityEvent[] | undefined,
  input: { id: string; content: string; isReplay: boolean }
): StudioActivityEvent[] {
  const content = sanitizeStudioActivityNarration(input.content);
  if (!content) return events ?? [];
  const current = events ?? [];
  // Some provider adapters emit a cumulative text snapshot where the ordered
  // activity contract expects a delta. The compatibility transcript may keep
  // that payload for old histories, but repeating it in the visible activity
  // lane creates the live/replay wall of text and can surface request analysis.
  if (isCumulativeStudioProcessText(content, current)) return current;
  const existingIndex = current.findIndex((event) => event.id === input.id);
  if (existingIndex >= 0) {
    const existing = current[existingIndex];
    if (existing?.kind !== "text" || existing.content === content) return current;
    const mergedContent = existing.content + content;
    if (!sanitizeStudioActivityNarration(mergedContent)) return current.filter((_event, index) => index !== existingIndex);
    return current.map((event, index) => (index === existingIndex ? { ...existing, content: mergedContent } : event));
  }
  if (input.isReplay && current.some((event) => event.kind === "text" && event.content === content)) return current;
  const last = current[current.length - 1];
  if (last?.kind === "text") {
    const mergedContent = joinStudioNarrationChunk(last.content, content);
    if (!sanitizeStudioActivityNarration(mergedContent)) return current.slice(0, -1);
    return current.map((event, index) => (index === current.length - 1 ? { ...last, content: mergedContent } : event));
  }
  return [...current, { id: input.id, kind: "text", content }];
}

export function upsertStudioToolActivity(events: StudioActivityEvent[] | undefined, input: Omit<StudioToolActivityEvent, "kind">): StudioActivityEvent[] {
  const current = events ?? [];
  const existingIndex = current.findIndex(
    (event) =>
      event.kind === "tool" &&
      ((input.toolCallId && event.toolCallId === input.toolCallId) || (!input.toolCallId && (event.id === input.id || event.name === input.name)))
  );
  if (existingIndex < 0) return [...current, { ...input, kind: "tool" }];
  return current.map((event, index) => {
    if (index !== existingIndex || event.kind !== "tool") return event;
    return {
      ...event,
      ...input,
      kind: "tool",
      meta: { ...(event.meta ?? {}), ...(input.meta ?? {}) },
    };
  });
}

export function upsertStudioProgressActivity(
  events: StudioActivityEvent[] | undefined,
  input: Omit<StudioProgressActivityEvent, "kind" | "id"> & { id?: string }
): StudioActivityEvent[] {
  const current = events ?? [];
  const id = input.id ?? `progress:${input.progressId}`;
  const existingIndex = current.findIndex((event) => event.kind === "progress" && event.progressId === input.progressId);
  const next: StudioProgressActivityEvent = { ...input, id, kind: "progress" };
  if (existingIndex < 0) return [...current, next];
  const existing = current[existingIndex];
  if (existing?.kind === "progress" && existing.stage === next.stage && existing.state === next.state && existing.id === next.id) {
    return current;
  }
  return current.map((event, index) => (index === existingIndex ? next : event));
}

export function isStudioLiveStatusSnapshot(content: string): boolean {
  const text = content.replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (isStudioKernelProgressCopy(text)) return true;
  if (/^(?:正在思考|正在处理|Thinking|Working)[.…]*(?:\s*\(\d+s\))?$/i.test(text)) return true;
  return /^(?:正在等待模型生成下一步|Waiting for the model to produce the next step|正在分析你的修改要求|正在根据执行结果继续处理|正在准备分析你的修改要求|Analyzing your requested changes|Continuing from the latest|Preparing to analyze your requested|Booting sandbox|Calling Claude|Calling (?:Atoms|openAtom)|Invoking (?:Claude|harness)|Coder is still working|Implementation is still working|Claude is still working|Waiting for model response|模型请求重试中|Retrying the model request|模型连接暂时中断|The model connection was interrupted)/i.test(
    text
  );
}

export function isStudioLivePhaseActivity(event: StudioActivityEvent): boolean {
  if (event.kind !== "text") return false;
  if (event.id.startsWith("phase:")) return true;
  return isStudioLiveStatusSnapshot(event.content);
}

export function withoutStudioLivePhaseActivity(events: StudioActivityEvent[] | undefined): StudioActivityEvent[] {
  return (events ?? []).filter((event) => !isStudioLivePhaseActivity(event));
}

// Match complete sentences only after joining stream chunks. Filtering a delta
// ending in "go" would corrupt a following "od" or an unrelated qualification.
function visibleProgress(text: string) {
  return sanitizeStudioActivityNarration(text)
    .replace(/(^\s*|[.!?]\s+)(?:\*\*)?all systems (?:are )?(?:good(?: to go)?|go|green)(?:\*\*)?(?:[.!](?:\*\*)?(?=\s|$)|(?=\s*$))/gi, "$1")
    .trim();
}

export function completeStudioActivity(
  events: StudioActivityEvent[] | undefined,
  fallbackContent: string,
  doneSummary?: string,
  emptySummary?: string
): { activityEvents: StudioActivityEvent[]; finalContent: string } {
  const current = withoutStudioLivePhaseActivity(events);
  let lastToolIndex = -1;
  for (let index = current.length - 1; index >= 0; index -= 1) {
    if (current[index]?.kind === "tool") {
      lastToolIndex = index;
      break;
    }
  }

  const trailingTextEvents =
    lastToolIndex < 0 ? [] : current.slice(lastToolIndex + 1).filter((event): event is Extract<StudioActivityEvent, { kind: "text" }> => event.kind === "text");
  const trailingText = trailingTextEvents
    .map((event) => event.content)
    // Contiguous provider deltas are coalesced by appendStudioTextActivity.
    // Multiple remaining text events therefore represent distinct paragraphs
    // (typically replay or a terminal summary), not fragments of one token.
    .join("\n\n")
    .trim();
  const trailingIds = new Set(trailingTextEvents.map((event) => event.id));
  const timelineWithoutTrailingAnswer = current.filter((event) => event.kind !== "text" || !trailingIds.has(event.id));
  const safeDoneSummary = sanitizeStudioNarration(doneSummary ?? "").trim();
  const safeTrailingText = isCumulativeStudioProcessText(trailingText, timelineWithoutTrailingAnswer)
    ? ""
    : visibleProgress(trailingText);
  const safeFallbackContent = isCumulativeStudioProcessText(fallbackContent, current) ? "" : visibleProgress(fallbackContent);
  const finalContent = safeDoneSummary || safeFallbackContent || safeTrailingText || emptySummary?.trim() || "";
  // Failed, cancelled, completed and in-flight turns all keep the ordered SSE
  // record. The answer lane may still use trailing text, but the timeline is
  // append-only and must not drop events when the run settles.
  return { activityEvents: current, finalContent };
}

/** Live phase labels such as "Booting sandbox…" belong in the bottom live
 * tail, not the durable timeline. Kept for replay of already-persisted rows. */

export function upsertStudioPhaseActivity(events: StudioActivityEvent[] | undefined, input: { id: string; content: string }): StudioActivityEvent[] {
  const content = input.content.trim();
  if (!content) return events ?? [];
  const current = events ?? [];
  const existingIndex = current.findIndex((event) => event.id === input.id);
  const next: Extract<StudioActivityEvent, { kind: "text" }> = { id: input.id, kind: "text", content };
  if (existingIndex < 0) return [...current, next];
  return current.map((event, index) => (index === existingIndex ? next : event));
}

export { parseStudioProgressActivity } from "./activity/progress";
export { isStudioKernelProgressCopy } from "./activity/progress";
export { repairLegacyStudioNarration } from "./activity/narration";
export { formatStudioProseForDisplay } from "./activity/narration";
export { sanitizeStudioNarration } from "./activity/narration";
export { sanitizeStudioActivityNarration } from "./activity/narration";
export { isCumulativeStudioProcessText } from "./activity/narration";
export { studioAssistantContentForDisplay } from "./activity/narration";
export { resolveStudioUiLanguage } from "./activity/narration";
export { buildStudioCompletionFallback } from "./activity/narration";
export { normalizeStudioToolOutput } from "./activity/narration";
export type { StudioToolKind } from "./activity/group-tools";
export { classifyStudioToolKind } from "./activity/group-tools";
export type { StudioActivityWorkGroup } from "./activity/group-tools";
export type { StudioActivityGroup } from "./activity/group-tools";
export { isStudioBackgroundPersistProgress } from "./activity/group-tools";
export { isStudioBackgroundPersistActivity } from "./activity/group-tools";
export function projectStudioActivityTimeline(events: StudioActivityEvent[], language: StudioUiLanguage = "en") {
  return groupPublicActivity(withoutStudioLivePhaseActivity(events), visibleProgress, language);
}
export { summarizeStudioToolGroup } from "./activity/group-tools";
