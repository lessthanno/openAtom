import type { ChatMessage } from "@/lib/types";
import { normalizeChatMessage } from "@/lib/normalizeChatMessage";
import { reconcileStudioTerminalHistory } from "@/lib/studioTurnProjection";
import { normalizeLegacyStudioProblems } from "@/lib/studioLifecycle";
import { type ChatMsg } from "./session-data";
import { SNAPSHOT_RESTORE_MISSING_RE } from "./studio-runtime";

function replayDuplicateKey(message: ChatMsg): string | null {
  if (message.role !== "assistant") return null;
  const agentKey = message.agent?.key ?? "assistant";
  return JSON.stringify({
    agentKey,
    agentName: message.agent?.name ?? "",
    agentRole: message.agent?.role ?? "",
    agentMission: message.agent?.mission ?? "",
    content: message.content.trim(),
    contentFinalized: message.contentFinalized ?? false,
    turnStatus: message.turnStatus ?? null,
    thinking: message.thinking?.trim() ?? "",
    thinkingDone: message.thinkingDone ?? false,
    thinkingDurationMs: message.thinkingDurationMs ?? null,
    turnId: message.turnId ?? null,
    turnStartedAt: message.turnStartedAt ?? null,
    activityEvents: message.activityEvents ?? [],
    files: message.files ?? [],
    problem: message.problem ?? null,
    questions: message.questions ?? [],
    answers: message.answers ?? null,
  });
}

function dedupeReplayHistory(messages: ChatMsg[]): ChatMsg[] {
  const next: ChatMsg[] = [];
  let seenInTurn = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant" && SNAPSHOT_RESTORE_MISSING_RE.test(message.content)) continue;
    if (message.role === "user") {
      seenInTurn = new Set<string>();
      next.push(message);
      continue;
    }
    const key = replayDuplicateKey(message);
    if (key && seenInTurn.has(key)) continue;
    if (key) seenInTurn.add(key);
    next.push(message);
  }
  return next;
}

export function normalizeHistory(messages: unknown): ChatMsg[] {
  if (!Array.isArray(messages)) return [];
  return normalizeLegacyStudioProblems(
    reconcileStudioTerminalHistory(dedupeReplayHistory(messages.map(normalizeChatMessage).filter((m): m is ChatMsg => m !== null)))
  );
}

function latestUserMessageIndex(messages: ChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}

function findLatestAgentMessage(messages: ChatMessage[], agentKey: string, turnId?: string): ChatMessage | undefined {
  const minIndex = latestUserMessageIndex(messages);
  for (let index = messages.length - 1; index > minIndex; index -= 1) {
    const message = messages[index];
    if (message?.role === "assistant" && message.agent?.key === agentKey && (!turnId || message.turnId === turnId)) return message;
  }
  return undefined;
}

export function hasReplayThinkingContent(messages: ChatMessage[], agentKey: string, turnId?: string): boolean {
  const message = findLatestAgentMessage(messages, agentKey, turnId);
  return Boolean(message && (message.thinking?.trim() || message.thinkingDone || message.thinkingDurationMs));
}

export function latestUserPrompt(messages: ChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user" && typeof message.content === "string") {
      const content = message.content.trim();
      if (content) return content;
    }
  }
  return "";
}

export function sanitizeAgentSpeakChunk(raw: string): string {
  if (!raw.trim()) return raw.includes("\n") ? raw : "";
  // harness may inline Claude-style <function_calls> payloads (including
  // full Write content). Those are tool-layer details and should not flood
  // the visible chat prose lane.
  const withoutCalls = raw.replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, "");
  // Keep readable spacing after block removal.
  return withoutCalls.trim() ? withoutCalls.replace(/\n{3,}/g, "\n\n") : "";
}
