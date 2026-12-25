import { INTERNAL_ACTIVITY_REFERENCE } from "@/lib/activity/narration";
import { sanitizeStudioActivityNarration, appendStudioTextActivity, upsertStudioProgressActivity, upsertStudioToolActivity } from "@/lib/studioActivityTimeline";
import { appendStudioStreamChunk } from "@/lib/studioStreamReplay";
import type { ChatMessage } from "@/lib/types";
import {
  type StudioProjectedTextChunk,
  type StudioProjectedTaskProgress,
  type StudioProjectedToolCall,
  type StudioProjectedFileDiff,
} from "./projection-types";

export function resolveStudioToolActivityId(input: { toolId?: string; eventId?: number | null; localSequence: number }): string {
  if (input.toolId) return `tool:${input.toolId}`;
  if (typeof input.eventId === "number" && Number.isFinite(input.eventId)) return `tool:event-${input.eventId}`;
  return `tool:local-${input.localSequence}`;
}

function finiteRevision(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Text delivery uses one projection for live SSE and reconnect replay. Stable
 * event ids make the ordered activity idempotent while the compatibility
 * content field remains available to older persisted histories. */

export function projectStudioTextChunk(message: ChatMessage, chunk: StudioProjectedTextChunk): ChatMessage {
  const text = chunk.content;
  if (!text || /<\/?(?:function_calls|tool_call|thinking|think|reasoning)\b/i.test(text)) return message;
  const sequence = Number(/^text:event-(\d+)$/.exec(chunk.activityId)?.[1]);
  const ordered = Number.isSafeInteger(sequence);
  const previous = message.activityEvents ?? [];
  // A single text row may contain many deltas. Deduplicate by sequence rather
  // than substring, so a new token that happens to repeat a word still lands.
  if (ordered && previous.some((event) => {
    if (event.kind !== "text") return false;
    const first = Number(/^text:event-(\d+)$/.exec(event.id)?.[1]);
    if (sequence === first) return true;
    if (event.throughEventId !== undefined) return first < sequence && sequence <= event.throughEventId;
    // Snapshots made before the per-paragraph cursor only retained the first id.
    return chunk.isReplay && first < sequence && event.content.includes(text);
  })) return message;

  const isReplay = chunk.isReplay && !ordered;
  // Decide on the assembled paragraph, not each token. Keep only the public
  // prefix and a continuation flag, never the rejected text in saved history.
  const tail = previous.at(-1);
  const row = tail?.kind === "text" ? tail : undefined;
  const prefix = row?.content ?? "";
  // A provider can split a blank line between two separate SSE events.
  const delta = row?.pendingLineBreak ? "\n" + text : text;
  if (row && !row.suppressUntilParagraph && !text.trim() && text.includes("\n")) {
    const entry = { ...row, content: prefix + text, ...(ordered && { throughEventId: sequence }) };
    const content = message.contentFinalized || message.turnStatus ? message.content : message.content + text;
    return { ...message, content, activityEvents: [...previous.slice(0, -1), entry] };
  }
  const paragraphs = (row?.suppressUntilParagraph ? delta : prefix + text).split(/\r?\n[ \t]*\r?\n/);
  const visible = paragraphs.map((part, index) =>
    index === 0 && row?.suppressUntilParagraph ? "" : sanitizeStudioActivityNarration(part));
  const suppressed = !!row?.suppressUntilParagraph || paragraphs.some((part, i) => {
    const plain = part.replace(/[`*]/g, "");
    return !visible[i] && (INTERNAL_ACTIVITY_REFERENCE.test(plain) || /\b(?:delivery|probes?|probeToken|all (?:the )?checks|live and fully functional)\b/i.test(plain));
  });
  if (suppressed) {
    const safe = [row?.suppressUntilParagraph ? prefix : "", ...visible].filter(Boolean).join("\n\n");
    const hidden = (row?.suppressUntilParagraph && paragraphs.length === 1) || (!visible.at(-1) && !!paragraphs.at(-1)?.trim());
    const entry = { kind: "text" as const, id: row?.id ?? chunk.activityId, content: safe,
      ...(hidden && { suppressUntilParagraph: true, pendingLineBreak: /\n[ \t]*$/.test(delta) }),
      ...(ordered && { throughEventId: sequence }) };
    const base = row ? previous.slice(0, -1) : previous;
    const content = message.contentFinalized || message.turnStatus ? message.content
      : prefix && message.content.endsWith(prefix) ? message.content.slice(0, -prefix.length) + safe
      : appendStudioStreamChunk(message.content, safe, isReplay);
    return { ...message, content, activityEvents: [...base, entry] };
  }
  const activityEvents = appendStudioTextActivity(previous, { id: chunk.activityId, content: text, isReplay });
  if (activityEvents === previous) return message;
  const last = activityEvents.at(-1);
  if (ordered && last?.kind === "text" && activityEvents.length >= previous.length) {
    activityEvents[activityEvents.length - 1] = { ...last, throughEventId: sequence };
  }
  const content = message.contentFinalized || message.turnStatus || activityEvents.length < previous.length
    ? message.content
    : appendStudioStreamChunk(message.content ?? "", text, isReplay);
  return { ...message, content, activityEvents };
}

export function projectStudioTaskProgress(message: ChatMessage, progress: StudioProjectedTaskProgress): ChatMessage {
  const previous = message.activityEvents?.find((event) => event.kind === "progress" && event.progressId === progress.progressId);
  if (progress.state === "running") {
    if (message.turnStatus) return message;
    if (previous?.kind === "progress") {
      if (previous.state !== "running") return message;
      if (previous.stage === "planning-response-received" && progress.stage === "planning-requested") return message;
      if (previous.stage === "design-response-received" && progress.stage === "design-requested") return message;
      if (previous.stage === "implementation-running" && progress.stage === "implementation-preparing") return message;
    }
  }
  const activityEvents = upsertStudioProgressActivity(message.activityEvents, progress);
  if (activityEvents === message.activityEvents) return message;
  return { ...message, activityEvents };
}

/** Project one tool event without allowing a delayed bounded snapshot to
 * overwrite a newer snapshot already present in the turn. */

export function projectStudioToolCall(
  message: ChatMessage,
  tool: StudioProjectedToolCall,
  options: { matchBy?: "auto" | "id-only"; activityId: string }
): ChatMessage {
  const previous = message.toolCalls ?? [];
  const index = tool.id
    ? previous.findIndex((call) => call.id === tool.id)
    : options.matchBy === "id-only"
      ? -1
      : typeof tool.name === "string"
        ? previous.findIndex((call) => !call.id && call.name === tool.name)
        : -1;
  const existing = index >= 0 ? previous[index] : undefined;
  const incomingRevision = finiteRevision(tool.meta?.outputRevision);
  const existingRevision = finiteRevision(existing?.meta?.outputRevision);
  if (incomingRevision !== null && existingRevision !== null && incomingRevision < existingRevision) return message;

  // Bounded output snapshots are emitted while the command is running, but a
  // delayed batch or reconnect replay can deliver one after tool_result. Keep
  // terminal state monotonic while still accepting the newer bounded output.
  const nextState = existing && existing.state !== "running" && tool.state === "running" ? existing.state : tool.state;

  const nextCall = {
    ...(tool.id ? { id: tool.id } : existing?.id ? { id: existing.id } : {}),
    name: tool.name ?? existing?.name ?? "tool",
    state: nextState,
    meta: { ...(existing?.meta ?? {}), ...(tool.meta ?? {}) },
  };
  return {
    ...message,
    toolCalls: index >= 0 ? previous.map((call, callIndex) => (callIndex === index ? nextCall : call)) : [...previous, nextCall],
    activityEvents: upsertStudioToolActivity(message.activityEvents, {
      id: options.activityId,
      ...(nextCall.id ? { toolCallId: nextCall.id } : {}),
      name: nextCall.name,
      state: nextCall.state,
      meta: nextCall.meta,
    }),
  };
}

export function isStudioProjectedSourcePath(path: string): boolean {
  const normalized = path.replace(/^\/home\/user\/app\//, "").replace(/^\.\//, "");
  return (
    Boolean(normalized) &&
    normalized !== ".impl-last-summary" &&
    !normalized.endsWith(".tsbuildinfo") &&
    !normalized.startsWith(".next/") &&
    !normalized.startsWith("node_modules/") &&
    !normalized.endsWith(".log")
  );
}

const STUDIO_MUTATION_TOOL_NAMES = new Set(["Write", "Edit", "write", "edit"]);

export function hasStudioProjectedSourceWrite(message: {
  files?: Array<{ path?: string }>;
  toolCalls?: ChatMessage["toolCalls"];
  activityEvents?: ChatMessage["activityEvents"];
}): boolean {
  if ((message.files ?? []).some((file) => typeof file.path === "string" && isStudioProjectedSourcePath(file.path))) return true;
  if ((message.toolCalls ?? []).some((tool) => STUDIO_MUTATION_TOOL_NAMES.has(tool.name ?? "") && tool.state === "done")) return true;
  return (message.activityEvents ?? []).some((event) => event.kind === "tool" && STUDIO_MUTATION_TOOL_NAMES.has(event.name) && event.state === "done");
}

/** A terminal sandbox diff replaces path guesses collected from Write/Edit
 * events. The same projection is used when the terminal event is replayed. */

export function projectStudioFileDiff(message: ChatMessage, files: StudioProjectedFileDiff[]): ChatMessage {
  const normalized = files
    .filter((file) => typeof file.path === "string" && file.path.trim())
    .map((file) => ({
      action: file.action === "编辑" ? "Edited" : file.action || "Edited",
      path: file.path,
      ...(typeof file.additions === "number" && Number.isFinite(file.additions) ? { additions: Math.max(0, Math.floor(file.additions)) } : {}),
      ...(typeof file.deletions === "number" && Number.isFinite(file.deletions) ? { deletions: Math.max(0, Math.floor(file.deletions)) } : {}),
    }));
  return { ...message, files: normalized };
}
