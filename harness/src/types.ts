/** Shared orchestrator and persona types. */

import type {
  StudioAgentDecisionEvent,
  StudioAgentDoneEvent,
  StudioAgentEnterEvent,
  StudioAgentQuestionEvent,
  StudioAgentSpeakEvent,
  StudioAgentThinkingEvent,
  StudioAgentToolEvent,
  StudioTaskProgressEvent,
  StudioPlan,
  StudioPlanEvent,
} from "./events/studio-events";
import type { StudioBuildCheckpoint } from "./runtime/studio-build-runtime";
import type { StudioResponseLanguage } from "./studio/response-language";

export interface Message {
  role: "user" | "assistant" | "system";
  content: string;
}

// ============================================================
// Orchestrator — internal Harness capability pipeline
// ============================================================

export interface AgentPersona {
  /** Stable internal capability id. It is not a second product identity. */
  key: string;
  /** Product identity. All Studio capabilities use Atoms. */
  name: string;
  /** Internal phase label used for telemetry and compatibility events. */
  role: string;
  /** Single uppercase letter for the avatar badge — no emojis */
  initial: string;
  /** Background color for the avatar badge */
  color: string;
  /** The agent's system prompt */
  systemPrompt: string;
  /** Internal lifecycle phase. The browser must not turn this into a chat role. */
  phase: "plan" | "design";
  /** Persona output is orchestration state, not a user-facing assistant message. */
  visibility: "internal";
  /** Bounded capability declaration used by registry validation and observability. */
  capabilities: readonly string[];
  /** Stable name of the contract produced by this capability. */
  outputContract: string;
  /** Scenario tags the Planner uses to pick this persona ("web-app", "payment", "always"). V2+ only. */
  scenarios?: string[];
  /** Skill hints the Planner may attach when invoking this persona. V2+ only. */
  skills?: string[];
}

/**
 * Structured question posed by an agent to the user mid-build. The user's
 * answer is fed back into the orchestrator so the conversation can resume
 * without restarting the whole pipeline.
 */
export interface AgentQuestion {
  /** Stable id — used to correlate answers back to the specific question */
  id: string;
  /** Prompt shown above the choices (or above the input) */
  q: string;
  /** `choice` = radio buttons rendered from `options`; `text` = free-form input */
  type: "choice" | "text";
  options?: string[];
}

export type OrchestratorEvent =
  | (Omit<StudioAgentEnterEvent, "agent"> & { agent: AgentPersona })
  | StudioAgentSpeakEvent
  | StudioAgentToolEvent
  | (Omit<StudioAgentQuestionEvent, "questions"> & {
      questions: AgentQuestion[];
    })
  | StudioAgentDecisionEvent
  | StudioAgentDoneEvent
  | StudioAgentThinkingEvent
  | StudioTaskProgressEvent
  /**
   * V2 only. Emitted once the Planner has produced a valid BuildPlan.
   * Carries only consumer-compatible planning passes. Runtime-owned graph
   * nodes remain internal and must not become persona bubbles.
   */
  | (Omit<StudioPlanEvent, "plan"> & {
      plan: StudioPlan;
    })
  | { type: "build_graph_state"; checkpoint: StudioBuildCheckpoint }
  | { type: "error"; message: string }
  /**
   * Emitted ONCE per paid LLM call (Planner / optional Designer).
   * carrying the upstream OpenRouter `x-openrouter-generation-id`.
   * Consumers (service) write a PENDING `llm_charges` row so cost
   * survives client refresh. `generationId: null` for non-OpenRouter
   * providers — consumer should no-op in that case (no cost endpoint).
   */
  | {
      type: "llm_call";
      agentKey: string;
      generationId: string | null;
    };

export interface OrchestratorAttachment {
  id: string;
  name: string;
  url: string;
  contentType?: string;
  size?: number;
}

export interface OrchestratorRequest {
  input: string;
  /** Original instruction without generated context. Defaults to input for standalone callers. */
  rawInput?: string;
  /** Language resolved before the service adds briefs, diagnostics or implementation instructions. */
  responseLanguage?: StudioResponseLanguage;
  buildType: "agent" | "app";
  hasGithubUrl: boolean;
  /**
   * When the user is iterating on an existing agent, pass the current
   * SKILL.md contents here. The Planner selects the minimum compatible graph
   * and the runtime adapter receives the existing workspace out of band.
   */
  existingSkillMd?: string;
  attachments?: OrchestratorAttachment[];
}
