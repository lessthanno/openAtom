import type {
  StudioAgentEnterEvent,
  StudioAgentQuestionEvent,
  StudioAgentSpeakEvent,
  StudioAgentToolEvent,
  StudioAgentToolMeta,
  StudioAgentMeta,
  StudioPlan,
  StudioQuestion,
  StudioTaskProgressStage,
  StudioToolState,
} from "./studio-events";
import type { StudioBuildCheckpoint } from "../runtime/studio-build-runtime";

export type WebBuildToolState = StudioToolState;

export type WebBuildEventType =
  | "agent_enter"
  | "agent_speak"
  | "agent_tool"
  | "agent_thinking"
  | "task_progress"
  | "agent_done"
  | "agent_question"
  | "agent_persisted"
  | "build_graph_state"
  | "plan"
  | "tool_use"
  | "tool_output"
  | "tool_result"
  | "turn_completed"
  | "final";

export type WebBuildAgentMeta = StudioAgentMeta;

export type WebBuildQuestion = StudioQuestion;

export interface WebBuildPlanStep {
  personaKey?: string;
  mission?: string;
  skills?: string[];
}

export interface WebBuildPlan extends Omit<StudioPlan, "intent" | "productType" | "roster"> {
  intent?: string;
  productType?: string;
  roster?: WebBuildPlanStep[];
}

export interface WebBuildToolUse {
  id?: string;
  name?: string;
  summary?: string;
}

export interface WebBuildToolResult {
  toolUseId?: string;
  name?: string;
  isError?: boolean;
  content?: string;
}

export interface WebBuildToolOutput {
  toolUseId: string;
  name: string;
  /** Bounded tail snapshot, not an unbounded delta. Replacing this value is
      replay-safe and keeps a collapsed Studio trace cheap to retain. */
  content: string;
  stream: "stdout" | "stderr" | "combined";
  truncated?: boolean;
  /** Monotonic revision scoped to one toolUseId. Consumers MUST ignore a
      snapshot whose revision is lower than the one already projected. */
  outputRevision: number;
  /** Alias retained in the durable event contract for generic ordered-event
      consumers. It currently equals outputRevision. */
  sequence: number;
}

export interface WebBuildFileDiff {
  path: string;
  action: "Added" | "Edited" | "Deleted";
  additions: number;
  deletions: number;
}

export interface WebBuildTurnDone {
  costUsd?: number;
  durationMs?: number;
  numTurns?: number;
}

export interface WebBuildEvent {
  /** Stable identity for one user-requested build turn. Every event emitted by
      the service for that turn carries the same value so replay cannot append
      a newer run to an older completed assistant message. */
  turnId?: string;
  /** Backend-owned start time for the whole user task, not an SSE segment. */
  turnStartedAt?: number;
  /** Total wall-clock duration for this user task, emitted at terminal. */
  durationMs?: number;
  /** Authoritative terminal result for the build turn. Clients must prefer
      this structured value over inferring success from human-readable copy. */
  terminalStatus?: "completed" | "failed" | "cancelled";
  phase?: string;
  message?: string;
  sessionId?: string;
  previewUrl?: string;
  turn?: number;
  appName?: string;
  appDescription?: string;
  error?: string;
  /** Authoritative user-facing result carried by the terminal event so a
      reconnect does not depend on an earlier agent_done frame. */
  summary?: string;
  content?: string;
  log?: string;
  harnessLog?: string;
  harnessWarn?: string;
  toolError?: string;
  turnDone?: WebBuildTurnDone;
  fileEdit?: { path?: string };
  /** Authoritative task-level filesystem diff, emitted once after the build
      runtime compares the start and end snapshots. */
  fileDiff?: WebBuildFileDiff[];
  type?: WebBuildEventType;
  fromPlanner?: boolean;
  toolUse?: WebBuildToolUse;
  toolOutput?: WebBuildToolOutput;
  toolResult?: WebBuildToolResult;
  plan?: WebBuildPlan;
  checkpoint?: StudioBuildCheckpoint;
  agentId?: string;
  snapshotId?: string;
  result?: {
    name?: string;
    description?: string;
    skillMd?: string;
  };
  agent?: StudioAgentEnterEvent["agent"];
  agentKey?: StudioAgentSpeakEvent["agentKey"];
  mission?: StudioAgentEnterEvent["mission"];
  tool?: StudioAgentToolEvent["tool"];
  state?: WebBuildToolState;
  meta?: (Record<string, unknown> & StudioAgentToolMeta) | undefined;
  questions?: StudioAgentQuestionEvent["questions"];
  requestId?: StudioAgentQuestionEvent["requestId"];
  /** agent_thinking payload (optional — only set when type === "agent_thinking"). */
  done?: boolean;
  stage?: StudioTaskProgressStage;
  progressState?: "running" | "completed";
  progressId?: string;
  occurredAt?: number;
}
