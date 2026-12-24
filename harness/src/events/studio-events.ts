import type { Decision } from "@atoms-demo/decision-primitive";

export type StudioToolState = "running" | "done" | "error";

export interface StudioAgentMeta {
  key: string;
  name: string;
  role: string;
  initial: string;
  color: string;
}

export interface StudioQuestion {
  id: string;
  q: string;
  type: "choice" | "text";
  options?: string[];
}

export interface StudioPlanStep {
  personaKey: string;
  mission: string;
  skills?: string[] | undefined;
}

export interface StudioPlan {
  intent: string;
  productType: "agent" | "web";
  roster: StudioPlanStep[];
  rationale?: string | undefined;
  /** User-facing plan draft shown before implementation starts. */
  summary?: string | undefined;
  status?: "awaiting_approval" | "approved" | undefined;
}

export interface StudioAgentToolMeta {
  text?: string;
  toolUseId?: string;
  summary?: string;
  /** Raw tool_use input (args) — surfaced in the UI as a collapsible ARGS
      block under the tool card. Keep as unknown so callers don't have to
      coerce into strings. */
  input?: unknown;
}

export interface StudioAgentEnterEvent {
  type: "agent_enter";
  agent: StudioAgentMeta;
  mission: string;
}

export interface StudioAgentSpeakEvent {
  type: "agent_speak";
  agentKey: string;
  content: string;
}

export interface StudioAgentToolEvent {
  type: "agent_tool";
  agentKey: string;
  tool: string;
  state: StudioToolState;
  meta?: Record<string, unknown> & StudioAgentToolMeta;
}

export interface StudioAgentQuestionEvent {
  type: "agent_question";
  agentKey: string;
  questions: StudioQuestion[];
  requestId?: string;
}

export interface StudioAgentDecisionEvent {
  type: "agent_decision";
  agentKey: string;
  decision: Decision;
  requestId?: string;
}

export interface StudioAgentDoneEvent {
  type: "agent_done";
  agentKey: string;
  summary?: string;
}

/** Public thinking boundary. Provider reasoning content is intentionally not
 * part of the wire contract; consumers may receive duration only. */
export interface StudioAgentThinkingEvent {
  type: "agent_thinking";
  agentKey: string;
  /** True on the terminal event; marks the end of the thinking block. */
  done?: boolean;
  /** Wall-clock duration of the thinking block, only on the terminal event. */
  durationMs?: number;
}

export type StudioTaskProgressStage =
  | "planning-requested"
  | "planning-response-received"
  | "plan-prepared"
  | "design-requested"
  | "design-response-received"
  | "design-validated"
  | "implementation-preparing"
  | "implementation-running"
  | "verification-running"
  | "verification-needs-repair"
  | "repair-running"
  | "verification-passed"
  | "finalization-running";

/** Public progress is a strict lifecycle fact, never model-authored prose or
 * hidden reasoning. `progressId` lets live delivery and replay update one
 * durable row without manufacturing percentages or ETAs. */
export interface StudioTaskProgressEvent {
  type: "task_progress";
  stage: StudioTaskProgressStage;
  progressState: "running" | "completed";
  progressId: string;
  occurredAt: number;
}

export interface StudioPlanEvent {
  type: "plan";
  plan: StudioPlan;
  fromPlanner: boolean;
  requestId?: string;
}

export type StudioSemanticEvent =
  | StudioAgentEnterEvent
  | StudioAgentSpeakEvent
  | StudioAgentToolEvent
  | StudioAgentQuestionEvent
  | StudioAgentDecisionEvent
  | StudioAgentDoneEvent
  | StudioAgentThinkingEvent
  | StudioTaskProgressEvent
  | StudioPlanEvent;
