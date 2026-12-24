import type { Decision } from "@atoms-demo/decision-primitive";

export interface AnswerPayload {
  decisionId: string;
  question: string;
  options: unknown;
  userChoice: unknown;
  requestId?: string;
}

export function buildAnswerPayload(decision: Decision | null, decisionId: string, userChoice: unknown, requestId?: string): AnswerPayload {
  const options = decision?.type === "choose" ? decision.options : decision?.type === "checklist" ? decision.items : null;
  return {
    decisionId,
    question: decision?.prompt ?? "",
    options,
    userChoice,
    ...(requestId ? { requestId } : {}),
  };
}
