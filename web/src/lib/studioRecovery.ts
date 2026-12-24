import { classifyStudioFailure } from "@atoms-demo/harness/studio/failure-summary";

export type StudioConversationMessage = {
  role?: unknown;
  content?: unknown;
  problem?: unknown;
  turnStatus?: unknown;
  turnId?: unknown;
  turnStartedAt?: unknown;
};

export const STUDIO_CONVERSATION_RESUME_MESSAGE =
  "Continue from the saved conversation. Reconstruct the agent from the original request and start implementation now.";

const LEGACY_STUDIO_RESUME_MESSAGES = new Set([
  "Continue building the app from the original request and start implementation now.",
  "Continue from the saved conversation. Reconstruct the app from the original request and start implementation now.",
  "Resume from saved conversation context and continue implementation now.",
]);

function isSyntheticResumeMessage(message: StudioConversationMessage): boolean {
  if (message.role !== "user" || typeof message.content !== "string") return false;
  const content = message.content.trim();
  return content === STUDIO_CONVERSATION_RESUME_MESSAGE || LEGACY_STUDIO_RESUME_MESSAGES.has(content);
}

/** Studio failures are excluded from a retry request context, but remain
 * durable visible conversation history. */
export function isRetryableStudioFailureMessage(message: StudioConversationMessage): boolean {
  if (message.role !== "assistant") return false;
  // A terminal build failure is durable conversation truth. It must survive
  // Preview restore and hydration; explicit Retry still branches from the
  // preceding user turn and removes the failed attempt via slicing.
  if (message.turnStatus === "failed") return false;
  if (message.problem && typeof message.problem === "object") {
    const kind = (message.problem as { kind?: unknown }).kind;
    if (kind === "studio-error") return true;
  }
  if (typeof message.content !== "string") return false;
  return classifyStudioFailure(message.content).retryable;
}

/**
 * Pick the user's actual instruction for Retry. The automatic recovery prompt
 * is orchestration metadata and must never replace the product request.
 */
export function latestStudioRetryPrompt(messages: StudioConversationMessage[], fallback = ""): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user" || typeof message.content !== "string") continue;
    const content = message.content.trim();
    if (content && !isSyntheticResumeMessage(message)) return content;
  }
  const safeFallback = fallback.trim();
  return safeFallback === STUDIO_CONVERSATION_RESUME_MESSAGE || LEGACY_STUDIO_RESUME_MESSAGES.has(safeFallback) ? "" : safeFallback;
}

/**
 * Retry starts a new attempt from clean conversation context. Remove old
 * failure cards and the synthetic recovery instruction before resubmitting.
 */
export function prepareStudioRetryHistory<T extends StudioConversationMessage>(messages: T[]): T[] {
  let retryFromIndex = -1;
  let retryContent = "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user" || typeof message.content !== "string") continue;
    const content = message.content.trim();
    if (content && !isSyntheticResumeMessage(message)) {
      retryFromIndex = index;
      retryContent = content;
      break;
    }
  }

  // Heal histories produced by the old Retry behavior, which could append the
  // same user instruction again with only empty agent markers/errors between.
  if (retryFromIndex > 0 && retryContent) {
    for (let index = retryFromIndex - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (!message) continue;
      const content = typeof message.content === "string" ? message.content.trim() : "";
      if (message.role === "user" && content === retryContent) {
        retryFromIndex = index;
        continue;
      }
      const isEmptyAssistantMarker = message.role === "assistant" && !content;
      if (isSyntheticResumeMessage(message) || isRetryableStudioFailureMessage(message) || isEmptyAssistantMarker) continue;
      break;
    }
  }

  // Regenerate semantics: retain the real user turn, discard every partial
  // agent/tool/error artifact produced after it, then start one fresh answer.
  const branch = retryFromIndex >= 0 ? messages.slice(0, retryFromIndex + 1) : messages;
  return branch.filter((message) => !isSyntheticResumeMessage(message) && !isRetryableStudioFailureMessage(message));
}

/**
 * Remove only synthetic orchestration prompts. Agent output, tools, problems,
 * and terminal failures are product history and must survive Retry, hydration,
 * and successful later attempts.
 */
export function settleStudioRetryHistory<T extends StudioConversationMessage>(messages: T[]): T[] {
  return messages.filter((message) => !isSyntheticResumeMessage(message));
}

/** A newer active turn appends to history; it never erases an older attempt. */
export function prepareStudioActiveTurnHistory<T extends StudioConversationMessage>(
  messages: T[],
  activeTurnId: string,
  activeTurnStartedAt?: number | null
): T[] {
  const safeTurnId = activeTurnId.trim();
  if (!safeTurnId) return messages;
  // The accepted user bubble also carries this turnId. Only skip when the
  // assistant owner for the live turn already exists; otherwise SSE has
  // nothing to project onto and the run disappears from the transcript.
  if (messages.some((message) => message?.role === "assistant" && message?.turnId === safeTurnId)) return messages;

  const marker = {
    role: "assistant",
    content: "",
    turnId: safeTurnId,
    ...(typeof activeTurnStartedAt === "number" && Number.isFinite(activeTurnStartedAt) ? { turnStartedAt: activeTurnStartedAt } : {}),
  } as T;
  return [...messages, marker];
}

/**
 * Active-turn markers are render-only anchors for the incoming SSE stream.
 * Persisting an empty marker can resurrect an abandoned turn after refresh,
 * so durable history contains it only after real content or terminal state is
 * projected onto the message.
 */
export function prepareStudioPersistedHistory<T extends StudioConversationMessage>(messages: T[]): T[] {
  return messages.filter((message) => {
    const hasDurablePayload = Object.entries(message as Record<string, unknown>).some(([key, value]) => {
      if (key === "role" || key === "content" || key === "turnId" || key === "turnStartedAt") return false;
      if (value === null || value === undefined || value === false || value === "") return false;
      if (Array.isArray(value)) return value.length > 0;
      if (typeof value === "object") return Object.keys(value).length > 0;
      return true;
    });
    const isEmptyActiveTurnMarker =
      message?.role === "assistant" &&
      message?.turnId &&
      typeof message.content === "string" &&
      !message.content.trim() &&
      !message.turnStatus &&
      !hasDurablePayload;
    return !isEmptyActiveTurnMarker;
  });
}

/**
 * A saved user request is enough to restart an unbuilt Studio app. Assistant
 * output is useful context, but it is not required: the sandbox can stop
 * before the planner emits its first response.
 */
export function hasResumableStudioConversation(messages: StudioConversationMessage[]): boolean {
  return messages.some((message) => message.role === "user" && typeof message.content === "string" && message.content.trim().length > 0);
}

export function shouldAutoResumeStudioConversation(_args: {
  messages: StudioConversationMessage[];
  pendingInitialPrompt: string;
  hasPersistedBuild: boolean;
}): boolean {
  // A recovery connection may resume an already-active backend turn, but it
  // must never synthesize a second build after a terminal turn. Doing that
  // races replayed history against a new SSE stream and is the root cause of
  // messages appearing, disappearing, then reappearing. A new turn is started
  // only by the pending creation handoff or an explicit user Retry.
  return false;
}

/**
 * Session creation persists the initial user message before routing to Studio.
 * That durable user bubble is not evidence that `/api/app/build` already ran:
 * a pending handoff must still start exactly one build after hydration.
 */
export function shouldAutoStartPendingStudioPrompt(args: {
  pendingInitialPrompt: string;
  hasAssistantHistory: boolean;
  hasPersistedBuild: boolean;
  hasRestorableSnapshot?: boolean;
}): boolean {
  return Boolean(args.pendingInitialPrompt.trim()) && !args.hasAssistantHistory && !args.hasPersistedBuild && !args.hasRestorableSnapshot;
}

export type StudioPreviewStaleAction = "keep-building" | "restore" | "unavailable";

/**
 * A first build's E2B sandbox serves the starter scaffold until the model
 * writes source. That is not a missing snapshot. Keep polling / show the
 * live frame instead of "Preview cannot be restored".
 */
export function resolveStudioPreviewStaleAction(input: {
  buildInProgress: boolean;
  hasLivePreviewUrl: boolean;
  hasSnapshot: boolean;
}): StudioPreviewStaleAction {
  if (input.buildInProgress) return "keep-building";
  if (input.hasLivePreviewUrl && !input.hasSnapshot) return "keep-building";
  if (!input.hasSnapshot) return "unavailable";
  return "restore";
}
export function isLiveStudioRuntimeState(state: unknown): boolean {
  return state === "active" || state === "restoring" || state === "deploying";
}

export type StudioSandboxRecoverySignal = "sandbox-prepared" | "preview-stale" | "preview-verified";

/**
 * A restored sandbox is only an intermediate state. Recovery may be cleared
 * once the preview has been probed successfully; otherwise a stale scaffold
 * can repeatedly reset its own retry limit and reopen forever.
 */
export function nextStudioSandboxRecoveryAttempt(current: number, signal: StudioSandboxRecoverySignal): number {
  if (signal === "preview-verified") return 0;
  if (signal === "preview-stale") return current + 1;
  return current;
}
