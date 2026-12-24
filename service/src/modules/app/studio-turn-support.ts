import { PREVIEW_LOG_PATH, PREVIEW_PROXY_PATH } from "./preview-proxy-source";

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

export const PREVIEW_DEV_COMMAND = `node ${PREVIEW_PROXY_PATH} > ${PREVIEW_LOG_PATH} 2>&1`;

// Each alternative must also avoid matching the shell containing the other patterns.
export const PREVIEW_PROCESSES =
  "[p]review-proxy.mjs|[s]cripts/dev.mjs|[n]pm run dev|[v]ite --config frontend/vite.config.ts|[v]ite/bin/vite.js|[b]ackend/src/index.ts|[n]ext dev|[n]ext-server";
export const PREVIEW_STOP_COMMAND = `pkill -f "${PREVIEW_PROCESSES}" 2>/dev/null || true; `;

export const STUDIO_SANDBOX_MAX_RECOVERIES = 1;

export type RuntimeOwner = { id: string };

export type AppDeployJobState = "running" | "done" | "error" | "cancelled";

export type AppDeployState = {
  state: AppDeployJobState;
  phase: string | null;
  logs: string[];
  url?: string;
  flyAppName?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
  lastEventId: number;
};

// ─────────────────────────────────────────────────────────
// Helpers (local-mode file plumbing)
// ─────────────────────────────────────────────────────────

export function sseHeaders(): Record<string, string> {
  return {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
    Connection: "keep-alive",
  };
}

export function studioBuildSseHeaders(sessionId: string, turnId?: string): Record<string, string> {
  return {
    ...sseHeaders(),
    "X-Session-Id": sessionId,
    ...(turnId ? { "X-Turn-Id": turnId } : {}),
  };
}

export {
  buildStudioApplyUserChangePrompt,
  buildStudioMissingMutationContinuePrompt,
  buildStudioRepairPrompt,
  isStudioImplMutationToolName,
  isStudioMutationOnlyFailure,
  isStudioNoSourceChangeFailure,
  nextStudioImplementationPrompt,
  STUDIO_IMPL_MUTATION_CONTINUATIONS,
  studioImplShouldContinueForMissingMutation,
} from "./studio-implementation-prompts";

export { buildStudioFailureSummary } from "@atoms-demo/harness";

export { isTransientPreviewDeliveryFailure } from "./turn/preview-probe";
export type { StudioCancellationProbe } from "./turn/preview-probe";
export { PREVIEW_CANCELLATION_POLL_MS } from "./turn/preview-probe";
export { runPreviewVerificationOperation } from "./turn/preview-probe";
export { waitForPreviewProbeRetry } from "./turn/preview-probe";
export { previewFetchSignal } from "./turn/preview-probe";
export { PLANNER_ANSWER_CANCEL_POLL_SECONDS } from "./turn/planner-answer";
export type { PlannerBlockingRedis } from "./turn/planner-answer";
export { StudioTurnCancelledError } from "./turn/planner-answer";
export { waitForPlannerListAnswer } from "./turn/planner-answer";
export { shouldReuseLiveRuntimeForRestoreOnlyTurn } from "./turn/turn-lifecycle";
export { shouldRequireSavedSnapshotForBuildSessionRestore } from "./turn/turn-lifecycle";
export { resolveBuildTurnRestoreRef } from "./turn/turn-lifecycle";
export { isStudioRuntimeReadyForBuildTurn } from "./turn/turn-lifecycle";
export { shouldIsolateBuildTurnFromPreviewRuntime } from "./turn/turn-lifecycle";
export { resolveTurnReconnectRestoreRef } from "./turn/turn-lifecycle";
export { activeTurnRequestAction } from "./turn/turn-lifecycle";
export { STUDIO_SETTLED_EXECUTION_STATUSES } from "./turn/turn-lifecycle";
export { isStudioSettledExecutionStatus } from "./turn/turn-lifecycle";
export { shouldReapOverlappingStudioTurn } from "./turn/turn-lifecycle";
export { redisLogHasTurnEnd, redisLogTerminalStatus } from "./turn/turn-lifecycle";
export { hasStudioTurnSourceWrite } from "./turn/turn-lifecycle";
export { resolveStudioTerminalStatus } from "./turn/turn-lifecycle";
export { completeStudioDraftAfterPersistence } from "./turn/turn-lifecycle";
export { guardStudioCompletionFinalization } from "./turn/turn-lifecycle";
export { currentImplTurnMessages } from "./turn/source-mutations";
export { lastAssistantCompletionText } from "./turn/source-mutations";
export { collectImplEditedPaths } from "./turn/source-mutations";
export { buildImplCompletionSummary } from "./turn/source-mutations";
export { isStudioSourceMutationPath } from "./turn/source-mutations";
export { studioImplementationMutationIssue } from "./turn/source-mutations";
export { resolveStudioImplementationMutationDiff } from "./turn/source-mutations";
export { collectStudioToolWritePaths } from "./turn/source-mutations";
export { PUBLIC_STUDIO_CONTROL_ERRORS } from "./turn/public-events";
export { STUDIO_PUBLIC_SENSITIVE_KEY_RE } from "./turn/public-events";
export { STUDIO_PUBLIC_ANSI_RE } from "./turn/public-events";
export { sanitizeStudioPublicText } from "./turn/public-events";
export { sanitizeStudioPublicValue } from "./turn/public-events";
export { studioPublicControlMessage } from "./turn/public-events";
export { sanitizeStudioPublicEvent } from "./turn/public-events";
export { extractImplSummary } from "./turn/turn-history";
export type { PersistedRuntimeMessage } from "./turn/turn-history";
export type { PersistedRuntimeToolArtifact } from "./turn/turn-history";
export type { PersistedRuntimeContextWindow } from "./turn/turn-history";
export type { PersistedStudioRuntimeState } from "./turn/turn-history";
export type { BuildTurnHistoryMessage } from "./turn/turn-history";
export { normalizeStudioInstruction } from "./turn/turn-history";
export { isContextDependentStudioConfirmation } from "./turn/turn-history";
export { selectStudioImplementationHistory } from "./turn/turn-history";
export type { ImplAttemptSummaryEnvelope } from "./turn/turn-history";
export { serializeImplAttemptSummary } from "./turn/turn-history";
export { implAttemptSummaryForRequest } from "./turn/turn-history";
export { STUDIO_IMPL_MAX_ATTEMPTS } from "./turn/implementation-policy";
export { STUDIO_IMPL_INITIAL_MAX_TURNS } from "./turn/implementation-policy";
export { STUDIO_IMPL_REPAIR_MAX_TURNS } from "./turn/implementation-policy";
export { isStudioImplementationRuntimeInterruption } from "./turn/implementation-policy";
export { isStudioImplementationTransportInterruption } from "./turn/implementation-policy";
export { studioImplementationRunPolicy } from "./turn/implementation-policy";
export { GENERATED_APP_LANGUAGE_RULE } from "./turn/implementation-policy";
export { parsePlannerIntent } from "./turn/implementation-policy";
export { buildPartialBuildResumeSkillMd } from "./turn/implementation-policy";
export { shouldUseStudioDirectPatchMode } from "./turn/implementation-policy";
export { buildExistingSourceIterationSkillMd } from "./turn/implementation-policy";
