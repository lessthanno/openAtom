import { type StudioProblem } from "@/lib/studioLifecycle";

export type StudioPreviewView = "ready" | "loading" | "restoring" | "reconnecting" | "reconnect-failed" | "building" | "unavailable" | "empty";

export function resolveStudioPreviewView({
  hasPreviewUrl = false,
  hasDisplayedPreview = false,
  previewReady = false,
  isRestoring = false,
  hydratingEditor = false,
  isResumingLiveRun = false,
  recoveryFailed = false,
  loading = false,
  hasCompletedBuild = false,
  runtimeBooting = false,
  runtimeFailed = false,
}: {
  hasPreviewUrl?: boolean;
  hasDisplayedPreview?: boolean;
  previewReady?: boolean;
  isRestoring?: boolean;
  hydratingEditor?: boolean;
  isResumingLiveRun?: boolean;
  recoveryFailed?: boolean;
  loading?: boolean;
  hasCompletedBuild?: boolean;
  runtimeBooting?: boolean;
  runtimeFailed?: boolean;
}): StudioPreviewView {
  // Presentation history is independent of current runtime availability.
  // Keep the existing document visible while its interactions are suspended.
  if (hasPreviewUrl && hasDisplayedPreview) return "ready";
  // A current runtime failure must not disappear behind a leftover loading
  // flag. Retry explicitly clears the problem when it takes ownership.
  if (runtimeFailed && recoveryFailed) return "reconnect-failed";
  const hasReadyFrame = hasPreviewUrl && previewReady && !runtimeBooting;
  if (hydratingEditor && !hasPreviewUrl) return "restoring";
  // Keep an existing iframe mounted. "building" / "restoring" unmount it and
  // flash the first-build empty state over a live preview.
  if (hasPreviewUrl && (isRestoring || !previewReady || runtimeBooting)) return "loading";
  if (isRestoring) return "restoring";
  if (hasReadyFrame) return "ready";
  if (loading) return "building";
  if (isResumingLiveRun) return "reconnecting";
  // A verification/recovery problem must not replace a Preview that is
  // already rendered. The right pane keeps the last known-good document and
  // shows a non-blocking problem banner over it instead.
  if (recoveryFailed) return "reconnect-failed";
  if (hasPreviewUrl) return "loading";
  if (hasCompletedBuild) return "unavailable";
  return "empty";
}

export function resolveStudioPreviewProjection(input: Parameters<typeof resolveStudioPreviewView>[0] & { previewProblem?: StudioProblem }): {
  view: StudioPreviewView;
  problem?: StudioProblem;
} {
  const view = resolveStudioPreviewView({
    ...input,
    recoveryFailed: Boolean(input.previewProblem),
  });

  // Preview renders one authoritative mode. A stale restore/reconnect problem
  // can accompany the last known-good frame or the dedicated failed state,
  // but it can never share the surface with restoring/building progress.
  if ((view === "ready" || view === "reconnect-failed") && input.previewProblem) {
    return { view, problem: input.previewProblem };
  }
  return { view };
}

// Build phases describe the agent's progress, not the health of an existing
// document. A failed build check is distinct from a disconnected runtime.
export function shouldBlockStudioPreviewInteraction(input: {
  hasDisplayedPreview: boolean;
  previewReady: boolean;
  isRestoring: boolean;
  previewPauseReason: "publishing" | "reconnecting" | null;
  problem?: Pick<StudioProblem, "code">;
}): boolean {
  if (!input.hasDisplayedPreview) return false;
  if (!input.previewReady || input.isRestoring || input.previewPauseReason) return true;
  return Boolean(input.problem && input.problem.code !== "PREVIEW_VERIFICATION_INCOMPLETE");
}

export function shouldShowStudioPreviewContinuityOverlay(input: {
  hasDisplayedPreview: boolean;
  previewInteractionBlocked: boolean;
  previewRefreshing: boolean;
  previewPauseReason: "publishing" | "reconnecting" | null;
  hasPreviewProblem: boolean;
}): boolean {
  if (!input.hasDisplayedPreview || input.hasPreviewProblem || input.previewPauseReason === "publishing") return false;
  // A paused document remains visible with an inline notice. Only a user
  // refresh may cover it while the iframe reloads.
  return input.previewRefreshing && !input.previewInteractionBlocked;
}

export function shouldHidePreviewAfterTerminalFailure(input: { failed: boolean; hadVerifiedPreviewBeforeTurn: boolean }): boolean {
  // File paths cannot distinguish generated source from the E2B starter
  // scaffold because both contain frontend/src/App.tsx. Only a
  // backend-verified, previously rendered Preview is safe to preserve.
  return input.failed && !input.hadVerifiedPreviewBeforeTurn;
}

export function studioPreviewEmptyCopy(
  view: "reconnect-failed" | "building" | "unavailable" | "empty",
  options: { hasCompletedBuild?: boolean } = {}
): { title: string; detail: string } {
  if (view === "reconnect-failed") {
    return { title: "Preview disconnected", detail: "Saved work is still here. Reconnect from this pane." };
  }
  if (view === "building") {
    if (options.hasCompletedBuild) {
      return { title: "Updating preview", detail: "This run is writing source changes." };
    }
    return { title: "Generating the app", detail: "It will appear here when ready." };
  }
  if (view === "unavailable") {
    return { title: "Preview unavailable", detail: "Source is saved. The preview environment is not running." };
  }
  return { title: "The generated app will appear here", detail: "" };
}

/** First-build identity copy must not sit on top of an in-progress follow-up or file write. */

export function shouldShowStudioPreviewEmptyIdentity(input: { view: StudioPreviewView; hasCompletedBuild: boolean; hasWrittenFiles: boolean }): boolean {
  if (input.view !== "building") return true;
  return !input.hasCompletedBuild && !input.hasWrittenFiles;
}

/** Do not obscure a live frame, decision, or resumed turn with an old failure. */
export function firstPreviewFailure(view: StudioPreviewView, problem?: StudioProblem) {
  if (view !== "empty" || problem?.surface !== "conversation" || problem.state !== "active") return;
  const title = /^(?:MODEL_PROVIDER_UNAVAILABLE|MODEL_RUNTIME_INTERRUPTED|AI_CONNECTION_ENDED)$/.test(problem.code) ||
    /^The AI service connection ended/i.test(problem.message)
    ? "AI connection ended"
    : /^(?:STUDIO_VERIFICATION_FAILED|STUDIO_APP_CHECK_FAILED)$/.test(problem.code) ||
        /^The generated app did not pass interaction/i.test(problem.message)
      ? "App check failed"
      : "Build interrupted";
  return {
    title,
    detail: "The build stopped before the preview was ready. Open Chat to review the last step and saved work.",
    error: {
      code: /^[A-Z0-9_]{1,80}$/.test(problem.code) ? problem.code : undefined,
      diagnosticId: problem.diagnosticId && /^[a-zA-Z0-9_-]{1,64}$/.test(problem.diagnosticId) ? problem.diagnosticId : undefined,
    },
  };
}
