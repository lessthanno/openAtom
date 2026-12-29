import { isTurnCancellationRequested } from "@/lib/session-events";
import { runStudioPlanGate } from "../studio-plan-gate";
import { waitForPlannerListAnswer } from "./planner-answer";
import type { TurnContext } from "./turn-context";

export function requestTurnPlan(ctx: TurnContext, approvalOnly = false, firstBuild = ctx.params.planBeforeWorkspace) {
  const { params, env, responseLanguage, emit, send, services, runtimeSessionId, turnId } = ctx;
  return runStudioPlanGate({
    approvalOnly,
    firstBuild,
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
        clock: ctx.clock,
        key: services.builderAnswerKey(runtimeSessionId, requestId),
        direction: "left",
        timeoutSeconds: 30 * 60,
        isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
      });
      if (!response) throw new Error(responseLanguage === "Chinese" ? "等待确认计划超时。" : "Timed out waiting for a planning decision.");
      const parsed = JSON.parse(response[1] ?? "{}") as { answers?: Record<string, string> };
      return parsed.answers ?? {};
    },
  });
}
