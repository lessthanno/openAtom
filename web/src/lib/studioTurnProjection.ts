import type { ChatMessage } from "@/lib/types";

export {
  buildStudioFailureSummary,
  isStudioCompletionGateIssue,
  isStudioNoSourceChangeIssue,
  isStudioVerificationIssue,
} from "@atoms-demo/harness/studio/failure-summary";

/** A terminal event may carry an error, but it still owns duration, tool
 * settlement, and stream shutdown. Only non-terminal event errors should take
 * the early transport-error path. */

export function shouldHandleStudioEventAsTransportError(event: { type?: string; error?: unknown }): boolean {
  if (!event.error || event.type === "turn_completed") return false;
  const code = typeof event.error === "string" ? event.error.trim().toUpperCase() : "";
  // Only explicit protocol control frames may interrupt the left-side Agent
  // turn before its authoritative terminal event. Tool failures, generated
  // app runtime/data-provider errors, and verification diagnostics remain in
  // the durable SSE timeline or the right-side Preview surface.
  return code === "QUOTA_INSUFFICIENT" || code === "MODEL_PROVIDER_UNAVAILABLE";
}

/** Pure lookup/update primitive shared by live SSE and replay. A turn id is
 * the primary identity; agent key is only a compatibility selector for old
 * events that predate turnId. */

export function projectStudioTurnMessage(
  history: ChatMessage[],
  input: { turnId?: string; agentKey: string | null; missingOwner?: "append" | "ignore"; patch: (message: ChatMessage) => ChatMessage }
): ChatMessage[] {
  const next = [...history];
  let latestUserIndex = -1;
  if (!input.turnId) {
    for (let index = next.length - 1; index >= 0; index -= 1) {
      if (next[index]?.role === "user") {
        latestUserIndex = index;
        break;
      }
    }
  }
  let turnFallbackIndex = -1;
  let unlabeledFallbackIndex = -1;
  for (let index = next.length - 1; index >= 0; index -= 1) {
    if (!input.turnId && index <= latestUserIndex) break;
    const message = next[index];
    if (!message || message.role !== "assistant") continue;
    if (input.turnId && message.turnId !== input.turnId) continue;
    if (input.turnId && turnFallbackIndex < 0) turnFallbackIndex = index;
    if (input.turnId && unlabeledFallbackIndex < 0 && !message.agent?.key) unlabeledFallbackIndex = index;
    if (input.agentKey === null || message.agent?.key === input.agentKey) {
      next[index] = input.patch(message);
      return next;
    }
  }
  // Legacy turns stored one unlabeled assistant. Do not let a later speaker
  // overwrite Mike's plan bubble after Alex has entered.
  if (input.agentKey && unlabeledFallbackIndex >= 0) {
    next[unlabeledFallbackIndex] = input.patch(next[unlabeledFallbackIndex]!);
    return next;
  }
  if (!input.agentKey && turnFallbackIndex >= 0) {
    next[turnFallbackIndex] = input.patch(next[turnFallbackIndex]!);
    return next;
  }
  if (!input.turnId) return next;
  const owner = input.patch({
    role: "assistant",
    content: "",
    turnId: input.turnId,
    ...(input.agentKey ? { agent: { key: input.agentKey, name: "", role: "", initial: "", color: "" } } : {}),
  });
  const userIndex = next.findIndex((message) => message.role === "user" && message.turnId === input.turnId);
  if (userIndex < 0) return input.missingOwner === "ignore" ? history : [...next, owner];
  let insertAt = userIndex + 1;
  while (insertAt < next.length && next[insertAt]?.role === "assistant" && next[insertAt]?.turnId === input.turnId) insertAt += 1;
  return [...next.slice(0, insertAt), owner, ...next.slice(insertAt)];
}

/** Resolve the request that owns a replayed turn. Newer requests must never
 * influence the language or fallback summary of an older terminal event. */

export function findStudioTurnUserContent(history: ChatMessage[], turnId: string): string {
  const explicitOwner = history.find((message) => message.role === "user" && message.turnId === turnId);
  if (explicitOwner) return explicitOwner.content;
  const assistantIndex = history.findIndex((message) => message.role === "assistant" && message.turnId === turnId);
  if (assistantIndex < 0) return "";
  for (let index = assistantIndex - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message?.role === "user") return message.content;
  }
  return "";
}

/** A reconnect replays several turns through one session stream. Once the
 * server identifies the currently active turn, events from older turns may
 * update their existing historical message but must never become the active
 * task, clear its loading state, or append a terminal card at the bottom. */

export function isStudioEventFromDifferentActiveTurn(input: {
  activeTurnId: string | null;
  eventTurnId?: string;
  eventType?: string;
  isReplay?: boolean;
}): boolean {
  if (!input.activeTurnId) return false;
  if (input.eventTurnId) return input.eventTurnId !== input.activeTurnId;
  if (input.isReplay === true) return true;
  // A live legacy terminal without turnId can only belong to the sole active
  // turn. Live legacy non-terminal frames are also allowed so an in-flight
  // producer from a rolling deployment can finish without losing its stream.
  return false;
}

export type { StudioProjectedToolCall } from "./projection/projection-types";
export type { StudioProjectedFileDiff } from "./projection/projection-types";
export type { StudioProjectedTextChunk } from "./projection/projection-types";
export type { StudioProjectedTaskProgress } from "./projection/projection-types";
export type { StudioProjectedTurnCompletion } from "./projection/projection-types";
export { resolveStudioToolActivityId } from "./projection/tool-events";
export { projectStudioTerminalProblem } from "./projection/turn-completion";
export { projectStudioTextChunk } from "./projection/tool-events";
export { projectStudioTaskProgress } from "./projection/tool-events";
export { projectStudioToolCall } from "./projection/tool-events";
export { isStudioProjectedSourcePath } from "./projection/tool-events";
export { hasStudioProjectedSourceWrite } from "./projection/tool-events";
export { resolveTerminalStatus } from "./projection/turn-completion";
export { projectStudioTurnCompletion } from "./projection/turn-completion";
export { projectStudioTerminalHistory } from "./projection/terminal-history";
export { reconcileStudioTerminalHistory } from "./projection/terminal-history";
export { projectStudioFileDiff } from "./projection/tool-events";
