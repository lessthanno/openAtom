import type { ChatMessage } from "./types";

// During a revision the current request has been consumed but the next one
// has not arrived yet. A later SSE request always takes precedence.
export function isPlanWaiting(pendingId: string | undefined, submittingId: string | null, running: boolean) {
  return pendingId ? submittingId === pendingId : running;
}

export function recordAcceptedStudioAnswer(history: ChatMessage[], agentKey: string, requestId: string, answers: Record<string, string>): ChatMessage[] {
  // Plan actions are control messages. Only clarification responses belong
  // in the submitted answers shown under the original questions.
  if (answers.__plan_action === "revise") return history;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (message?.role !== "assistant" || message.agent?.key !== agentKey) continue;
    const next = [...history];
    if (answers.__plan_action === "approve") {
      const plan = message.planDraft;
      if (!plan || (plan.requestId && plan.requestId !== requestId)) return history;
      next[i] = { ...message, planDraft: { ...plan, status: "approved" } };
    } else {
      next[i] = { ...message, answers, ...(answers.__skip_all === "true" ? { skippedQuestions: true } : {}) };
    }
    return next;
  }
  return history;
}
