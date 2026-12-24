import { isTurnCancellationRequested } from "@/lib/session-events";
import { runStudioPlanGate } from "../studio-plan-gate";
import { waitForPlannerListAnswer } from "./planner-answer";
import type { OpenTurnWorkspaceResult } from "./open-workspace";

export function requestTurnPlan(ctx: OpenTurnWorkspaceResult, approvalOnly = false) {
  const { params, env, responseLanguage, emit, send, services, session, runtimeSessionId, turnId } = ctx;
  return runStudioPlanGate({
    approvalOnly,
    planningRetry: params.planningRetry,
    message: params.message,
    language: responseLanguage,
    env,
    emit: {
      agentEnter: (agent, mission) => emit.agentEnter(agent, mission),
      agentSpeak: (key, content) => emit.agentSpeak(key, content),
      agentQuestion: (key, questions, requestId) => emit.agentQuestion(key, questions, requestId),
      agentDone: (key, summary) => emit.agentDone(key, summary),
      raw: event => send(event),
    },
    waitForAnswers: async requestId => {
      const response = await waitForPlannerListAnswer({
        key: services.builderAnswerKey(session.sessionId, requestId),
        direction: "left",
        timeoutSeconds: 30 * 60,
        isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
      });
      if (!response) throw new Error("Timed out waiting for a planning decision.");
      const parsed = JSON.parse(response[1] ?? "{}") as { answers?: Record<string, string> };
      return parsed.answers ?? {};
    },
  });
}
