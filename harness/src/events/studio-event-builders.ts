import type { Decision } from "@atoms-demo/decision-primitive";
import type {
  StudioAgentDecisionEvent,
  StudioAgentDoneEvent,
  StudioAgentEnterEvent,
  StudioAgentMeta,
  StudioAgentQuestionEvent,
  StudioAgentSpeakEvent,
  StudioAgentThinkingEvent,
  StudioAgentToolEvent,
  StudioAgentToolMeta,
  StudioPlan,
  StudioPlanEvent,
  StudioQuestion,
  StudioToolState,
} from "./studio-events";

export function studioAgentEnter(agent: StudioAgentMeta, mission: string): StudioAgentEnterEvent {
  return {
    type: "agent_enter",
    agent,
    mission,
  };
}

export function studioAgentSpeak(agentKey: string, content: string): StudioAgentSpeakEvent {
  return {
    type: "agent_speak",
    agentKey,
    content,
  };
}

export function studioAgentTool(
  agentKey: string,
  tool: string,
  state: StudioToolState,
  meta?: (Record<string, unknown> & StudioAgentToolMeta) | undefined
): StudioAgentToolEvent {
  return {
    type: "agent_tool",
    agentKey,
    tool,
    state,
    ...(meta ? { meta } : {}),
  };
}

export function studioAgentQuestion(agentKey: string, questions: StudioQuestion[], requestId?: string): StudioAgentQuestionEvent {
  return {
    type: "agent_question",
    agentKey,
    questions,
    ...(requestId ? { requestId } : {}),
  };
}

export function studioAgentDecision(agentKey: string, decision: Decision, requestId?: string): StudioAgentDecisionEvent {
  return {
    type: "agent_decision",
    agentKey,
    decision,
    ...(requestId ? { requestId } : {}),
  };
}

export function studioAgentDone(agentKey: string, summary?: string): StudioAgentDoneEvent {
  return {
    type: "agent_done",
    agentKey,
    ...(summary ? { summary } : {}),
  };
}

export function studioAgentThinking(agentKey: string, payload: { done?: boolean; durationMs?: number }): StudioAgentThinkingEvent {
  return {
    type: "agent_thinking",
    agentKey,
    ...(payload.done !== undefined ? { done: payload.done } : {}),
    ...(payload.durationMs !== undefined ? { durationMs: payload.durationMs } : {}),
  };
}

export function studioPlan(plan: StudioPlan, fromPlanner: boolean, requestId?: string): StudioPlanEvent {
  return {
    type: "plan",
    plan,
    fromPlanner,
    ...(requestId ? { requestId } : {}),
  };
}
