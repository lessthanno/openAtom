import { useEffect, useLayoutEffect, useCallback } from "react";
import { apiFetch } from "@/lib/apiUrl";
import { resolveStudioTurnStatus } from "@/lib/studioSendState";
import { shouldVerifyPreviewAfterStreamEnd } from "@/lib/studioEventStream";
import { isStudioRuntimeBootPhase, resolvePhaseAfterVerifiedPreview } from "@/lib/studioLivePhase";
import { nextStudioSandboxRecoveryAttempt, prepareStudioActiveTurnHistory } from "@/lib/studioRecovery";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useReopenSandbox } from "./use-reopen-sandbox";
import {
  type AppRuntimeStatus,
  resolveInvalidPreviewRuntimeAction,
  SANDBOX_RECONNECT_FAILED_MESSAGE,
  PREVIEW_HEALTH_CHECK_FAILED_MESSAGE,
} from "./studio-runtime";
import { stringValue } from "./session-data";

export function usePreviewHealth(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useReopenSandbox>
) {
  const {
    sidRef,
    restoreSidRef,
    reopenInFlightRef,
    lastBuildTerminalRef,
    verifiedPreviewRef,
    turnHadVerifiedPreviewRef,
    loading,
    setLoading,
    loadingRef,
    dispatchLifecycle,
    lifecycleRef,
    raiseLocalProblem,
    clearPreviewRecoveryError,
    setHistory,
    historyRef,
    activeTurnIdRef,
    activeTurnStartedAtRef,
    setActiveTurnStartedAt,
    getSavedSnapshotRestoreRef,
    setPhase,
    clearPreviewRefreshTimer,
    finishPreviewRefresh,
    publishInFlightRef,
    deployCancelInFlightRef,
    streamRecoverUntilRef,
    sandboxRecoverAttemptsRef,
    previewStatusSeqRef,
    setIframeUrl,
    setPreviewReady,
    previewReadyRef,
    displayedPreviewUrlRef,
    setIsRestoring,
    setIsResumingLiveRun,
    runtimeSid,
    setRuntimeSid,
    runtimeSidRef,
    iframeUrlRef,
    clearPreviewRevealTimer,
    preserveLoadedPreviewDuringRestart,
    setPreviewUrlPendingLoad,
    keepWorkspaceTabsReady,
    ensureBuiltAgentForUrl,
    setFollowBuildStream,
    turnCancellationPendingRef,
    cancellationTurnIdRef,
    setTurnCancellationPendingState,
    MAX_SANDBOX_RECOVER_ATTEMPTS,
    postInFlight,
    postInFlightRef,
    reopenSandboxRef,
    checkPreviewRuntimeRef,
    clearPreviewStatusPoll,
    schedulePreviewStatusPoll,
    setSystemNotice,
    showSnapshotRestoreUnavailable,
    reopenSandbox,
  } = state;

  useLayoutEffect(() => {
    reopenSandboxRef.current = reopenSandbox;
  }, [reopenSandbox]);

  const checkPreviewRuntime = useCallback(
    async (reason: "mount" | "manual" | "poll" | "stream" = "mount") => {
      const appRef = sidRef.current || runtimeSidRef.current;
      if (!appRef) return;
      if (postInFlightRef.current && reason !== "manual") return;
      if (publishInFlightRef.current || deployCancelInFlightRef.current) {
        schedulePreviewStatusPoll(1_000);
        return;
      }
      if (reopenInFlightRef.current !== null) return;
      const ticket = ++previewStatusSeqRef.current;
      try {
        const res = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/status`, {
          method: "POST",
        });
        const status = (await res.json().catch(() => ({}))) as AppRuntimeStatus;
        if (ticket !== previewStatusSeqRef.current || publishInFlightRef.current || deployCancelInFlightRef.current || reopenInFlightRef.current !== null)
          return;

        const invalidRuntimeAction = resolveInvalidPreviewRuntimeAction({
          responseOk: res.ok,
          state: status.state,
          cancellationPending: turnCancellationPendingRef.current,
          liveBuild: loadingRef.current || Boolean(activeTurnIdRef.current) || postInFlightRef.current,
        });
        if (invalidRuntimeAction === "settle-cancelled") {
          clearPreviewStatusPoll();
          setTurnCancellationPendingState(false);
          setFollowBuildStream(false);
          setLoading(false);
          setIsResumingLiveRun(false);
          setIsRestoring(false);
          setPhase("Build stopped.");
          setSystemNotice("Build stopped.");
          dispatchLifecycle({
            type: "turn-terminal",
            turnId: lifecycleRef.current.attempt.turnId ?? `cancelled:${lifecycleRef.current.attempt.attemptId ?? appRef}`,
            status: "cancelled",
          });
          return;
        }

        if (invalidRuntimeAction === "recover") {
          clearPreviewStatusPoll();
          if (!preserveLoadedPreviewDuringRestart()) {
            iframeUrlRef.current = "/";
            setIframeUrl("/");
            setPreviewReady(false);
          }
          setIsRestoring(true);
          setPhase("Opening sandbox + restoring source…");
          setSystemNotice("Opening sandbox + restoring source…");
          const restoreRef = getSavedSnapshotRestoreRef();
          if (!restoreRef) {
            showSnapshotRestoreUnavailable();
            return;
          }
          const nextRecoveryAttempt = nextStudioSandboxRecoveryAttempt(sandboxRecoverAttemptsRef.current, "preview-stale");
          if (nextRecoveryAttempt > MAX_SANDBOX_RECOVER_ATTEMPTS) {
            setIsRestoring(false);
            setPhase("");
            setSystemNotice("");
            raiseLocalProblem({
              code: "SANDBOX_RECONNECT_FAILED",
              owner: "preview",
              surface: "preview",
              title: "Preview reconnect failed",
              message: SANDBOX_RECONNECT_FAILED_MESSAGE,
              action: "retry-preview",
            });
            dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", document: "unavailable", verification: "incomplete" } });
            return;
          }
          sandboxRecoverAttemptsRef.current = nextRecoveryAttempt;
          restoreSidRef.current = restoreRef;
          void reopenSandboxRef.current?.();
          return;
        }

        if (status.sessionId && status.sessionId !== runtimeSidRef.current) {
          runtimeSidRef.current = status.sessionId;
          setRuntimeSid(status.sessionId);
        }
        const statusActiveTurnId = status.activeTurn === true ? stringValue(status.activeTurnId) : "";
        const statusCancellingTurnId = status.cancelling === true ? stringValue(status.cancellingTurnId) || statusActiveTurnId : "";
        const cancellationWasPending = turnCancellationPendingRef.current;
        const localExecution = lifecycleRef.current.attempt.execution;
        const ignoreStaleActiveTurn = localExecution === "cancelled" || lifecycleRef.current.attempt.request === "posting";
        const turnStatus = resolveStudioTurnStatus({
          activeTurn: status.activeTurn === true,
          activeTurnId: statusActiveTurnId || null,
          cancelling: status.cancelling === true,
          cancellingTurnId: statusCancellingTurnId || null,
          cancellationPending: cancellationWasPending,
          cancellationTurnId: cancellationTurnIdRef.current,
        });
        if (!ignoreStaleActiveTurn) {
          dispatchLifecycle({
            type: "runtime-turn-synced",
            activeTurnId: statusActiveTurnId || null,
            cancellingTurnId: statusCancellingTurnId || null,
          });
        }
        setTurnCancellationPendingState(ignoreStaleActiveTurn ? false : turnStatus.cancellationPending);
        cancellationTurnIdRef.current = ignoreStaleActiveTurn
          ? null
          : turnStatus.cancellationPending
            ? statusActiveTurnId || cancellationTurnIdRef.current
            : null;
        if (statusActiveTurnId && !ignoreStaleActiveTurn) {
          if (!turnHadVerifiedPreviewRef.current.has(statusActiveTurnId)) {
            turnHadVerifiedPreviewRef.current.set(statusActiveTurnId, verifiedPreviewRef.current);
          }
          activeTurnIdRef.current = statusActiveTurnId;
          const statusActiveTurnStartedAt = Number(status.activeTurnStartedAt);
          if (Number.isFinite(statusActiveTurnStartedAt) && statusActiveTurnStartedAt > 0) {
            activeTurnStartedAtRef.current = statusActiveTurnStartedAt;
            setActiveTurnStartedAt(statusActiveTurnStartedAt);
          }
          const activeHistory = prepareStudioActiveTurnHistory(historyRef.current, statusActiveTurnId, activeTurnStartedAtRef.current);
          if (activeHistory.length !== historyRef.current.length) {
            historyRef.current = activeHistory;
            setHistory(activeHistory);
          }
        } else if (status.activeTurn !== true) {
          activeTurnIdRef.current = null;
          activeTurnStartedAtRef.current = null;
          setActiveTurnStartedAt(null);
        }
        if (turnStatus.followBuildStream && !ignoreStaleActiveTurn) {
          setFollowBuildStream(true);
          setLoading(true);
          setIsResumingLiveRun(true);
        } else if (!postInFlightRef.current) {
          setFollowBuildStream(false);
          setLoading(false);
          setIsResumingLiveRun(false);
          if (cancellationWasPending && !turnStatus.cancellationPending && status.activeTurn !== true) {
            setPhase("Build stopped.");
            setSystemNotice("Build stopped.");
          }
        }

        if (status.state === "deploying") {
          if (!preserveLoadedPreviewDuringRestart("publishing")) {
            setIframeUrl("/");
            setPreviewReady(false);
            setIsRestoring(true);
          }
          setPhase("Publishing your app…");
          setSystemNotice("Publishing your app…");
          schedulePreviewStatusPoll(4_000);
          return;
        }

        if (status.state === "building") {
          // The sandbox is serving its starter page, not generated source.
          // Wait on this turn; do not reveal the scaffold or initiate restore.
          if (!preserveLoadedPreviewDuringRestart()) {
            setIframeUrl("/");
            setPreviewReady(false);
            setIsRestoring(false);
          }
          setPhase((current) => (isStudioRuntimeBootPhase(current) ? "" : current));
          schedulePreviewStatusPoll(2_500);
          return;
        }

        if (status.state === "starting-preview") {
          const retained = preserveLoadedPreviewDuringRestart();
          if (!retained) {
            setIframeUrl("/");
            setPreviewReady(false);
            setIsRestoring(true);
          }
          setPhase(retained ? "" : "Starting preview…");
          setSystemNotice(retained ? "" : "Starting preview…");
          schedulePreviewStatusPoll(2_500);
          return;
        }

        if (status.previewUrl && /^https?:\/\//.test(status.previewUrl)) {
          clearPreviewStatusPoll();
          clearPreviewRecoveryError();
          dispatchLifecycle({
            type: "preview-state",
            preview: { runtime: "ready", document: "ready", verification: "passed", lastGoodUrl: status.previewUrl },
          });
          verifiedPreviewRef.current = true;
          sandboxRecoverAttemptsRef.current = nextStudioSandboxRecoveryAttempt(sandboxRecoverAttemptsRef.current, "preview-verified");
          streamRecoverUntilRef.current = 0;
          setPreviewUrlPendingLoad(status.previewUrl, {
            forcePending: reason === "manual" && iframeUrlRef.current !== status.previewUrl,
          });
          if (turnStatus.cancellationPending) {
            setPhase("Stopping build…");
            setSystemNotice("Stopping build…");
            schedulePreviewStatusPoll(750);
          } else {
            if (!status.activeTurn) {
              setIsResumingLiveRun(false);
              setLoading(false);
            }
            setPhase((current) => (current === "Publishing your app…" ? "" : resolvePhaseAfterVerifiedPreview(current)));
            setSystemNotice((current) => (current === "Publishing your app…" ? "" : resolvePhaseAfterVerifiedPreview(current)));
          }
          ensureBuiltAgentForUrl(status.previewUrl, {
            id: status.sessionId ?? runtimeSidRef.current ?? "local",
          });
          keepWorkspaceTabsReady();
          return;
        }
        if (turnStatus.cancellationPending) {
          setPhase("Stopping build…");
          setSystemNotice("Stopping build…");
          schedulePreviewStatusPoll(750);
          return;
        }
        if (reason === "manual") {
          finishPreviewRefresh();
          if (previewReadyRef.current && /^https?:\/\//.test(iframeUrlRef.current)) {
            return;
          }
        }
        if (!preserveLoadedPreviewDuringRestart()) {
          setIframeUrl("/");
          setPreviewReady(false);
          setIsRestoring(true);
        }
        const waitMessage = status.error || (status.state === "active" ? "Connecting to sandbox…" : "Starting preview…");
        setPhase(waitMessage);
        setSystemNotice(waitMessage);
        schedulePreviewStatusPoll(2_500);
      } catch {
        if (ticket !== previewStatusSeqRef.current || reopenInFlightRef.current !== null) return;
        if (reason === "manual" || displayedPreviewUrlRef.current === iframeUrlRef.current) {
          finishPreviewRefresh();
          previewReadyRef.current = false;
          setPreviewReady(false);
          setIsRestoring(false);
          raiseLocalProblem({
            code: "PREVIEW_HEALTH_CHECK_FAILED",
            owner: "preview",
            surface: "preview",
            title: "Preview failed the availability check",
            message: PREVIEW_HEALTH_CHECK_FAILED_MESSAGE,
            action: "retry-preview",
          });
          dispatchLifecycle({ type: "preview-state", preview: { verification: "incomplete" } });
        }
      }
    },
    [
      clearPreviewRecoveryError,
      clearPreviewStatusPoll,
      ensureBuiltAgentForUrl,
      finishPreviewRefresh,
      getSavedSnapshotRestoreRef,
      keepWorkspaceTabsReady,
      preserveLoadedPreviewDuringRestart,
      raiseLocalProblem,
      schedulePreviewStatusPoll,
      setPreviewUrlPendingLoad,
      setTurnCancellationPendingState,
      showSnapshotRestoreUnavailable,
    ]
  );

  useLayoutEffect(() => {
    checkPreviewRuntimeRef.current = checkPreviewRuntime;
  }, [checkPreviewRuntime]);

  useEffect(() => {
    return () => clearPreviewStatusPoll();
  }, [clearPreviewStatusPoll]);

  useEffect(() => {
    return () => clearPreviewRevealTimer();
  }, [clearPreviewRevealTimer]);

  useEffect(() => {
    return () => clearPreviewRefreshTimer();
  }, [clearPreviewRefreshTimer]);

  useEffect(() => {
    if (!runtimeSid || postInFlight || loading) return;
    // Settling a failed/stopped turn is not a request to restore its sandbox.
    // Keep the original diagnostic until an explicit retry or a new build.
    if (!shouldVerifyPreviewAfterStreamEnd(lastBuildTerminalRef.current)) return;
    const timer = window.setTimeout(() => {
      if (!shouldVerifyPreviewAfterStreamEnd(lastBuildTerminalRef.current)) return;
      void checkPreviewRuntime("mount");
    }, 250);
    return () => window.clearTimeout(timer);
  }, [runtimeSid, postInFlight, loading, checkPreviewRuntime]);

  return { checkPreviewRuntime };
}
