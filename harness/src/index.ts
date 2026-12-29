/**
 * @atoms-demo/harness: planning, the build graph, checkpoints and gates.
 * Sandbox commands, storage and browsers stay behind ports owned by service/.
 */

// Plan-driven internal capability orchestrator.
export { orchestrate, type AskUser, type OrchestratorOptions } from "./runtime/orchestrator";
export { planMode } from "./runtime/plan-mode";
export { resolveStudioResponseLanguage, studioLanguageDirective, type StudioResponseLanguage } from "./studio/response-language";
export { runClaudeSdk } from "./llm/claude-sdk";
export {
  generateStudioModelMessage,
  streamStudioModelMessage,
  resolveOpenAiCompatibleBaseUrl,
  type AnthropicLikeMessage,
  type AnthropicLikeMessageParam,
  type AnthropicLikeTool,
  type GenerateStudioModelRequest,
  type GenerateStudioModelResult,
} from "./llm/genkit-runtime";
export {
  createRuntimeState,
  query,
  loop,
  type AgentRuntimeState,
  type AgentRuntimeMode,
  type AgentRuntimeContextWindow,
  type AgentRuntimePendingQuestion,
  type AgentRuntimeToolArtifact,
} from "./runtime/runtime";

// GitHub fetch tool — for grounding agent generation in real repo content.
export { detectGithubUrl, fetchRepo, formatRepoContext, type GithubRepoContext } from "./tools/github-fetch";

// Orchestrator types
export type { AgentPersona, AgentQuestion, OrchestratorEvent, OrchestratorRequest, Message } from "./types";

// Paid persona profiles. Every profile retains the Atoms identity.
export { PERSONA_REGISTRY, getPersona, validateRegistry, PLANNER, DESIGNER } from "./builder/personas";

// Pure build-graph model and versioned capability/artifact contracts.
export {
  STUDIO_CAPABILITY_IDS,
  CAPABILITY_MANIFESTS,
  studioBuildNodeId,
  createStudioBuildGraph,
  ensureStudioBuildGraphCapabilities,
  validateStudioBuildGraph,
  topologicallySortStudioBuildGraph,
  type StudioCapabilityId,
  type ArtifactGate,
  type CapabilityExecutor,
  type ArtifactContract,
  type CapabilityManifest,
  type StudioBuildGraphNode,
  type StudioBuildGraph,
  type BuildGraphValidationCode,
  type BuildGraphValidationIssue,
  type BuildGraphValidationResult,
} from "./builder/build-graph";
export {
  STUDIO_ARTIFACT_GATES,
  SingleTurnStudioCheckpointStore,
  createAwaitingRuntimeCheckpoint,
  executeStudioBuildGraph,
  diffWorkspaceSnapshots,
  type StudioBuildExecutionStatus,
  type StudioBuildNodeStatus,
  type StudioGateStatus,
  type StudioBuildArtifact,
  type StudioCapabilityArtifactOutput,
  type StudioCapabilityExecutionResult,
  type StudioGateEvaluation,
  type WorkspaceSnapshotFile,
  type WorkspaceSnapshot,
  type StudioFileDiff,
  type StudioBuildNodeState,
  type StudioBuildGateState,
  type StudioBuildExecutionError,
  type StudioBuildCheckpoint,
  type StudioCheckpointStore,
  type StudioCapabilityExecutionContext,
  type StudioGateEvaluationContext,
  type StudioBuildRuntimeAdapter,
  type ExecuteStudioBuildGraphOptions,
} from "./runtime/studio-build-runtime";

// Build Plan schema + Planner runner (useful for tests / external callers
// that want to run the planner standalone).
export {
  buildPlanSchema,
  rosterStepSchema,
  clarifyRequestSchema,
  clarifyQuestionSchema,
  parseBuildPlan,
  parsePlannerResponse,
  fallbackPlan,
  type BuildPlan,
  type RosterStep,
  type ClarifyRequest,
  type ClarifyQuestion,
  type PlannerResponse,
} from "./builder/build-plan";
export { runPlanner, type RunPlannerRequest, type RunPlannerResult } from "./builder/planner";
export {
  studioAgentDone,
  studioAgentEnter,
  studioAgentQuestion,
  studioAgentSpeak,
  studioAgentThinking,
  studioAgentTool,
  studioPlan,
} from "./events/studio-event-builders";
export type {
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
  StudioPlanStep,
  StudioQuestion,
  StudioSemanticEvent,
  StudioTaskProgressEvent,
  StudioTaskProgressStage,
  StudioToolState,
} from "./events/studio-events";
export type {
  WebBuildAgentMeta,
  WebBuildEvent,
  WebBuildEventType,
  WebBuildFileDiff,
  WebBuildPlan,
  WebBuildPlanStep,
  WebBuildQuestion,
  WebBuildToolResult,
  WebBuildToolState,
  WebBuildToolUse,
  WebBuildTurnDone,
} from "./events/web-build-events";
export {
  buildStudioFailureSummary,
  classifyStudioFailure,
  isStudioCompletionGateIssue,
  isStudioNoSourceChangeIssue,
  isStudioVerificationIssue,
  type StudioFailureCode,
  type StudioFailureLanguage,
  type StudioTurnStage,
} from "./studio/failure-summary";
