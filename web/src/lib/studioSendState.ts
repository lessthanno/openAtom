import type { ChatMessage } from "@/lib/types";

export function appendAcceptedStudioUserMessage(history: ChatMessage[], content: string, turnId?: string): ChatMessage[] {
  const normalized = content.trim();
  if (!normalized) return history;

  // The session stream can deliver the first SSE event before the async POST
  // response reaches the browser. Temporarily lift that turn's assistant
  // owner, append the accepted user message, then put the owner back so the
  // transcript remains causal without losing already projected activity.
  const earlyTurnMessages = turnId ? history.filter((message) => message.role === "assistant" && message.turnId === turnId) : [];
  const stableHistory = earlyTurnMessages.length > 0 ? history.filter((message) => !(message.role === "assistant" && message.turnId === turnId)) : history;
  const last = stableHistory[stableHistory.length - 1];
  const sameOpenUser = last?.role === "user" && last.content.trim() === normalized && (!last.turnId || Boolean(turnId && last.turnId === turnId));
  if (sameOpenUser) {
    const stamped = turnId && last.turnId !== turnId ? { ...last, turnId } : last;
    const nextStable = stamped === last ? stableHistory : [...stableHistory.slice(0, -1), stamped];
    if (earlyTurnMessages.length > 0) return [...nextStable, ...earlyTurnMessages];
    return stamped === last ? history : nextStable;
  }

  return [
    ...stableHistory,
    {
      role: "user",
      content: normalized,
      ...(turnId ? { turnId } : {}),
    },
    ...earlyTurnMessages,
  ];
}

const VISIBLE_STUDIO_AGENT_KEYS = new Set(["lead", "impl"]);

// A request for clarification from Revise replaces the pending decision.
// Do not render the old approval button alongside a new questionnaire.
export function presentStudioQuestions(message: ChatMessage, questions: NonNullable<ChatMessage["questions"]>) {
  if (message.planDraft?.status === "awaiting_approval" && !message.turnStatus) {
    return { ...message, questions, planDraft: undefined, answers: undefined, skippedQuestions: undefined };
  }
  return { ...message, questions };
}

export function restoreStudioPendingInteraction(
  history: ChatMessage[],
  pending: { requestId?: string; agentKey: string; questions: NonNullable<ChatMessage["questions"]> } | null | undefined
): ChatMessage[] {
  if (!pending?.questions.length) return history;
  const next = [...history];
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const message = next[index];
    if (message?.role !== "assistant" || message.agent?.key !== pending.agentKey) continue;
    if (pending.questions[0]?.id === "__plan__") {
      if (!message.planDraft || (pending.requestId && message.planDraft.requestId !== pending.requestId)) {
        next[index] = {
          ...message,
          planDraft: { summary: pending.questions[0].q, status: "awaiting_approval", ...(pending.requestId ? { requestId: pending.requestId } : {}) },
        };
      }
      return next;
    }
    if (!message.questions?.length || message.planDraft?.status === "awaiting_approval") {
      next[index] = presentStudioQuestions(message, pending.questions);
    }
    return next;
  }
  return history;
}

export function shouldAppendStudioAgentTurnMessage(history: ChatMessage[], agentKey: string, turnId: string | undefined, isReplay: boolean): boolean {
  if (!VISIBLE_STUDIO_AGENT_KEYS.has(agentKey)) return false;
  if (turnId) {
    // Keep one bubble per visible speaker in a turn: Mike drafts and confirms
    // the plan, then Alex implements it. Internal planner/designer hand-offs
    // stay out of the transcript.
    return !history.some((message) => message.role === "assistant" && message.turnId === turnId && message.agent?.key === agentKey);
  }
  if (!isReplay) return true;
  return !history.some((message) => message.role === "assistant" && message.agent?.key === agentKey);
}

/** The transcript shows the team leader and the engineer. Internal planner,
 * designer and spec-author roles stay backend orchestration details. */
export function shouldRenderStudioAgentActivity(agentKey: string | undefined): boolean {
  return agentKey === "impl" || agentKey === "lead";
}

export function resolveStudioTurnStatus(state: {
  activeTurn: boolean;
  activeTurnId?: string | null;
  cancelling: boolean;
  cancellingTurnId?: string | null;
  cancellationPending: boolean;
  cancellationTurnId?: string | null;
}): {
  followBuildStream: boolean;
  cancellationPending: boolean;
} {
  if (!state.activeTurn) return { followBuildStream: false, cancellationPending: false };

  const activeTurnId = state.activeTurnId?.trim() || null;
  const cancellingTurnId = state.cancellingTurnId?.trim() || null;
  const localCancellationTurnId = state.cancellationTurnId?.trim() || null;
  // Preserve compatibility with a rolling-deploy response that only exposes
  // booleans. Once identities are present, cancellation can fence only the
  // active turn it belongs to.
  const serverCancellationMatches = state.cancelling && (!activeTurnId || !cancellingTurnId || cancellingTurnId === activeTurnId);
  const localCancellationMatches = state.cancellationPending && (!activeTurnId || !localCancellationTurnId || localCancellationTurnId === activeTurnId);
  const cancellationPending = serverCancellationMatches || localCancellationMatches;
  if (cancellationPending) return { followBuildStream: false, cancellationPending: true };
  return { followBuildStream: true, cancellationPending: false };
}

export function isStudioComposerBusy(state: {
  loading: boolean;
  postInFlight: boolean;
  isResumingLiveRun: boolean;
  followBuildStream: boolean;
  cancellationPending?: boolean;
  backgroundPersist?: boolean;
}): boolean {
  if (state.backgroundPersist) {
    return state.postInFlight || state.cancellationPending === true;
  }
  return state.loading || state.postInFlight || state.isResumingLiveRun || state.followBuildStream || state.cancellationPending === true;
}
