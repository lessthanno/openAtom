import { settlePendingInteraction } from "./interaction-recovery";
import { flushSync } from "react-dom";
import type { WebBuildEvent } from "@atoms-demo/harness";
import { shouldVerifyPreviewAfterStreamEnd } from "@/lib/studioEventStream";
import { buildStudioCompletionFallback, resolveStudioUiLanguage } from "@/lib/studioActivityTimeline";
import { reconcileStudioTerminalHistory, projectStudioTerminalHistory, resolveTerminalStatus, isStudioVerificationIssue } from "@/lib/studioTurnProjection";
import { isStudioPreviewRuntimeFailure } from "@/lib/studioLivePhase";
import { type BuildEventState } from "./use-build-events";
import { createLocalStudioProblem, isHttpUrl } from "./studio-runtime";
import { stringValue } from "./session-data";
import { shouldHidePreviewAfterTerminalFailure } from "./preview-view";

export function applyTerminalEvent(
  state: BuildEventState,
  j: WebBuildEvent,
  eventTurnId: string | undefined,
  activeTurnIdBeforeEvent: string | null | undefined
) {
  const {
    lastBuildTerminalRef,
    turnHadVerifiedPreviewRef,
    setLoading,
    dispatchLifecycle,
    lifecycleRef,
    raiseStudioProblem,
    raiseLocalProblem,
    setHistory,
    historyRef,
    activeTurnIdRef,
    activeTurnStartedAtRef,
    setActiveTurnStartedAt,
    getSavedSnapshotRestoreRef,
    previewStatusSeqRef,
    setIframeUrl,
    setPreviewReady,
    previewReadyRef,
    setIsRestoring,
    setIsResumingLiveRun,
    iframeUrlRef,
    lastPreviewBootPhase,
    setFollowBuildStream,
    turnCancellationPendingRef,
    cancellationTurnIdRef,
    setTurnCancellationPendingState,
    pendingCompletionSummariesRef,
    persistCurrentSessionImmediately,
    settleInterruptedPreview,
  } = state;
  if (j.type === "turn_completed") {
    // turn_completed is the sole terminal boundary for build UX. Preview
    // may keep running or be restored later, but it must never keep the
    // task stream/Working state alive.
    // Invalidate any older `/status` request before it can revive this
    // terminal turn as running.
    previewStatusSeqRef.current += 1;
    const cancellationWon =
      turnCancellationPendingRef.current || lifecycleRef.current.attempt.execution === "cancelling" || lifecycleRef.current.attempt.execution === "cancelled";
    const terminalError = typeof j.error === "string" ? j.error.trim() : "";
    const status = resolveTerminalStatus(cancellationWon ? "cancelled" : j.terminalStatus, terminalError);
    const terminalFailed = status === "failed";
    lastBuildTerminalRef.current = status;
    settlePendingInteraction(state);
    const source = (j as { source?: { kind?: string } }).source;
    if (status === "completed" && source?.kind === "snapshot") {
      state.hasRestorableSnapshotRef.current = true;
      state.markWorkspaceEstablished();
    }
    if (!shouldVerifyPreviewAfterStreamEnd(lastBuildTerminalRef.current)) {
      settleInterruptedPreview();
    }
    const verificationIssue = terminalFailed && (isStudioVerificationIssue(terminalError) || (j as { code?: string }).code === "STUDIO_VERIFICATION_FAILED");
    const terminalTurnId =
      eventTurnId || activeTurnIdBeforeEvent || lifecycleRef.current.attempt.turnId || `turn:${lifecycleRef.current.attempt.attemptId ?? "unknown"}`;
    const alreadyCancelled = historyRef.current.some(
      (message) => message.role === "assistant" && message.turnStatus === "cancelled" && (!eventTurnId || message.turnId === terminalTurnId)
    );
    if (alreadyCancelled) {
      setFollowBuildStream(false);
      setTurnCancellationPendingState(false);
      cancellationTurnIdRef.current = null;
      setLoading(false);
      setIsResumingLiveRun(false);
      activeTurnIdRef.current = null;
      activeTurnStartedAtRef.current = null;
      setActiveTurnStartedAt(null);
      void persistCurrentSessionImmediately(historyRef.current);
      return true;
    }
    // The first saved build can settle before the delayed /status probe.
    // A missing frame in that interval is not a failed availability check.
    if (status === "completed" && source?.kind === "snapshot" && state.runtimeSidRef.current && !isHttpUrl(iframeUrlRef.current)) {
      setIsRestoring(true);
      state.setPreviewRuntimePhase("loading-preview");
    }
    dispatchLifecycle({ type: "turn-terminal", turnId: terminalTurnId, status });
    const hadVerifiedPreviewBeforeTurn = turnHadVerifiedPreviewRef.current.get(terminalTurnId);
    const displayedApp = verificationIssue && previewReadyRef.current && isHttpUrl(iframeUrlRef.current) &&
      state.displayedPreviewUrlRef.current === iframeUrlRef.current;
    if (verificationIssue) {
      const retained = displayedApp || (hadVerifiedPreviewBeforeTurn && state.displayedPreviewUrlRef.current === iframeUrlRef.current);
      raiseStudioProblem(
        createLocalStudioProblem({
          code: "PREVIEW_VERIFICATION_INCOMPLETE",
          owner: "preview",
          surface: "preview",
          title: "The app did not pass verification",
          message: retained
            ? "The preview may include unverified changes. Retry the build in chat."
            : "Retry the build in chat to get a verified preview.",
          action: retained && !previewReadyRef.current ? "retry-preview" : "none",
          attemptId: lifecycleRef.current.attempt.attemptId,
          turnId: terminalTurnId,
          technicalDetails: terminalError,
        })
      );
      dispatchLifecycle({ type: "preview-state", preview: { verification: "incomplete" } });
    }
    setFollowBuildStream(false);
    setTurnCancellationPendingState(false);
    cancellationTurnIdRef.current = null;
    setLoading(false);
    setIsResumingLiveRun(false);
    activeTurnIdRef.current = null;
    activeTurnStartedAtRef.current = null;
    setActiveTurnStartedAt(null);
    const durationMs = typeof j.durationMs === "number" && Number.isFinite(j.durationMs) ? j.durationMs : undefined;
    const latestUserContent = [...historyRef.current].reverse().find((message) => message.role === "user")?.content;
    const responseLanguage = resolveStudioUiLanguage(typeof latestUserContent === "string" ? latestUserContent : "", historyRef.current);
    const terminalSummary =
      typeof j.summary === "string" && j.summary.trim()
        ? j.summary.trim()
        : status === "completed"
          ? pendingCompletionSummariesRef.current.get(terminalTurnId)
          : undefined;
    const terminalFileDiff = Array.isArray(j.fileDiff) ? j.fileDiff : undefined;
    const terminalDiagnosticId = stringValue((j as { diagnosticId?: unknown }).diagnosticId);
    const terminalCode = stringValue((j as { code?: unknown }).code);
    const terminalStage = stringValue((j as { stage?: unknown }).stage);
    if (terminalFailed && isStudioPreviewRuntimeFailure(terminalCode, terminalStage)) {
      lastPreviewBootPhase.current = lastPreviewBootPhase.current || terminalStage;
      raiseLocalProblem({
        code: terminalCode || "STUDIO_RUNTIME_INTERRUPTED",
        diagnosticId: terminalDiagnosticId,
        owner: "preview",
        surface: "preview",
        title: "Preview environment interrupted",
        message: getSavedSnapshotRestoreRef()
          ? "The preview was interrupted. Retry to reconnect. If a new environment is needed, saved code can be restored but local records are not included."
          : "The build environment stopped before Preview was saved. Existing activity is preserved. Retry from the conversation.",
        action: getSavedSnapshotRestoreRef() ? "retry-preview" : "none",
      });
      previewReadyRef.current = false;
      setPreviewReady(false);
      setIsRestoring(false);
      dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", verification: "incomplete" } });
    }
    let terminalHistory = historyRef.current;
    flushSync(() => {
      setHistory((previousHistory) => {
        const latestAssistantFiles = [...previousHistory].reverse().find((message) => message.role === "assistant" && message.turnId === terminalTurnId)?.files;
        const nextHistory = reconcileStudioTerminalHistory(
          projectStudioTerminalHistory(previousHistory, {
            turnId: terminalTurnId,
            ...(terminalFileDiff !== undefined ? { fileDiff: terminalFileDiff } : {}),
            // If a terminal somehow races a newer turn after the guard
            // above, it may settle an existing historical message only. It
            // must never append a stale failure beneath the current task.
            appendIfMissing: !activeTurnIdBeforeEvent || activeTurnIdBeforeEvent === terminalTurnId,
            completion: {
              ...(durationMs !== undefined ? { durationMs } : {}),
              status,
              ...(terminalFailed && terminalError ? { error: terminalError } : {}),
              ...(terminalSummary ? { summary: terminalSummary } : {}),
              ...(terminalDiagnosticId ? { diagnosticId: terminalDiagnosticId } : {}),
              ...(terminalCode ? { code: terminalCode } : {}),
              ...(terminalStage ? { stage: terminalStage } : {}),
              language: responseLanguage,
              emptySummary: buildStudioCompletionFallback(latestAssistantFiles, responseLanguage),
            },
          })
        );
        historyRef.current = nextHistory;
        terminalHistory = nextHistory;
        return nextHistory;
      });
    });
    pendingCompletionSummariesRef.current.delete(terminalTurnId);
    // The first live frame can mount before the API exists or while the agent
    // is checking sample data. Reload once after the verified snapshot, never
    // on replay or on follow-ups where the user already has an active page.
    if (hadVerifiedPreviewBeforeTurn === false && status === "completed" && source?.kind === "snapshot" && iframeUrlRef.current !== "/") {
      state.setPreviewVersion((version) => version + 1);
    }
    if (!displayedApp && hadVerifiedPreviewBeforeTurn !== undefined && shouldHidePreviewAfterTerminalFailure({ failed: terminalFailed, hadVerifiedPreviewBeforeTurn })) {
      // A fresh E2B runtime starts with a neutral scaffold. If the model
      // fails before writing user source, never promote that scaffold into
      // the product Preview after the terminal event.
      if (!verificationIssue && !isStudioPreviewRuntimeFailure(terminalCode, terminalStage)) {
        raiseLocalProblem({
          code: "PREVIEW_BUILD_FAILED",
          owner: "preview",
          surface: "preview",
          title: "The build failed before the preview was ready",
          message: "Retry the build in chat.",
          action: "none",
        });
      }
      state.verifiedPreviewRef.current = false;
      iframeUrlRef.current = "/";
      setIframeUrl("/");
      previewReadyRef.current = false;
      setPreviewReady(false);
      setIsRestoring(false);
      dispatchLifecycle({ type: "preview-state", preview: { document: "unavailable", verification: "incomplete" } });
    }
    turnHadVerifiedPreviewRef.current.delete(terminalTurnId);
    // `agent_persisted` and `[DONE]` can arrive in the same event batch.
    // Stage the sealed turn before either path flushes so a quick refresh
    // cannot overwrite it with the last user-only snapshot.
    void persistCurrentSessionImmediately(terminalHistory);
  }
  return false;
}
