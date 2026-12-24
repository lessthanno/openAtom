import { skipInitialPreviewCheck } from "./interaction-recovery";
import { useEffect, useLayoutEffect, useCallback, useRef, useState } from "react";
import { previewRequest, STATUS_TIMEOUT_MS, RESTORE_TIMEOUT_MS } from "./preview-request";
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
    sid,
    sidRef,
    cancelRestore,
    isRestoring,
    isRestoringRef,
    pendingRestoreRef,
    previewOperationSeqRef,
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

  const statusRequest = useRef<AbortController | null>(null);
  const cancelStatus = useCallback(() => {
    previewStatusSeqRef.current += 1;
    statusRequest.current?.abort();
    statusRequest.current = null;
    clearPreviewStatusPoll();
  }, [clearPreviewStatusPoll, previewStatusSeqRef]);
  useLayoutEffect(() => cancelStatus, [cancelStatus, sid]);

  const [slowRestore, setSlowRestore] = useState(false);
  const failPreview = useCallback((reason: "timeout" | "stopped" | "health") => {
    const timeout = reason === "timeout";
    const stopped = reason === "stopped";
    cancelStatus();
    cancelRestore();
    finishPreviewRefresh();
    previewReadyRef.current = false;
    setPreviewReady(false);
    setIsRestoring(false);
    setPhase("");
    setSystemNotice("");
    raiseLocalProblem({
      code: stopped ? "PREVIEW_WAIT_STOPPED" : timeout ? "PREVIEW_RESTORE_TIMEOUT" : "PREVIEW_HEALTH_CHECK_FAILED",
      owner: "preview",
      surface: "preview",
      title: stopped ? "Stopped waiting for preview" : timeout ? "Preview restore timed out" : "Preview failed the availability check",
      message: stopped
        ? "The server may still be restoring your project. Retry to check its status."
        : timeout ? "Preview is taking too long. Retry to check the existing environment." : PREVIEW_HEALTH_CHECK_FAILED_MESSAGE,
      action: "retry-preview",
    });
    dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", document: "unavailable", verification: "incomplete" } });
  }, [cancelRestore, cancelStatus, finishPreviewRefresh, raiseLocalProblem, dispatchLifecycle, previewReadyRef, setPreviewReady, setIsRestoring, setPhase, setSystemNotice]);

  const stopPreviewWait = useCallback((reason: "timeout" | "stopped" = "stopped") => {
    if (!isRestoringRef.current || loadingRef.current || activeTurnIdRef.current || postInFlightRef.current || publishInFlightRef.current) return;
    failPreview(reason);
  }, [failPreview, isRestoringRef, loadingRef, activeTurnIdRef, postInFlightRef, publishInFlightRef]);

  // Bound the complete wait, including repeated valid but nonterminal polls.
  // A new phase or a heartbeat does not restart this timer.
  useEffect(() => {
    if (!isRestoring || loading || postInFlight) {
      setSlowRestore(false);
      return;
    }
    const slow = window.setTimeout(() => setSlowRestore(true), 45_000);
    const timer = window.setTimeout(() => stopPreviewWait("timeout"), RESTORE_TIMEOUT_MS);
    return () => {
      window.clearTimeout(slow);
      window.clearTimeout(timer);
    };
  }, [sid, isRestoring, loading, postInFlight, stopPreviewWait]);

  const checkPreviewRuntime = useCallback(
    async (reason: "mount" | "manual" | "poll" | "stream" = "mount") => {
      const appRef = sidRef.current || runtimeSidRef.current;
      if (!appRef) return;
      const beforeFirstPreview = () => !getSavedSnapshotRestoreRef() && !verifiedPreviewRef.current;
      if (skipInitialPreviewCheck({
        hasSource: !beforeFirstPreview(), cancelling: turnCancellationPendingRef.current,
        pending: Boolean(state.pendingRequestRef.current), loading: loadingRef.current,
        manual: reason === "manual", restoring: isRestoringRef.current,
      })) return;
      if (postInFlightRef.current && reason !== "manual") return;
      if (publishInFlightRef.current === "building" || deployCancelInFlightRef.current) {
        schedulePreviewStatusPoll(1_000);
        return;
      }
      if (reopenInFlightRef.current !== null) return;
      const ticket = ++previewStatusSeqRef.current;
      const generation = previewOperationSeqRef.current;
      const ownsStatus = () => ticket === previewStatusSeqRef.current && generation === previewOperationSeqRef.current &&
        appRef === (sidRef.current || runtimeSidRef.current) && reopenInFlightRef.current === null &&
        publishInFlightRef.current !== "building" && !deployCancelInFlightRef.current;
      statusRequest.current?.abort();
      const controller = new AbortController();
      statusRequest.current = controller;
      const pendingTurn = () =>
        state.pendingRequestRef.current && !turnCancellationPendingRef.current && !beforeFirstPreview() ? activeTurnIdRef.current : null;
      const showVerifiedPreview = (url: string, sessionId?: string) => {
        clearPreviewStatusPoll();
        pendingRestoreRef.current = null;
        clearPreviewRecoveryError();
        dispatchLifecycle({
          type: "preview-state",
          preview: { runtime: "ready", document: "ready", verification: "passed", lastGoodUrl: url },
        });
        verifiedPreviewRef.current = true;
        sandboxRecoverAttemptsRef.current = nextStudioSandboxRecoveryAttempt(sandboxRecoverAttemptsRef.current, "preview-verified");
        streamRecoverUntilRef.current = 0;
        setPreviewUrlPendingLoad(url, {
          forcePending: reason === "manual" && iframeUrlRef.current !== url,
        });
        ensureBuiltAgentForUrl(url, {
          id: sessionId ?? runtimeSidRef.current ?? "local",
        });
        keepWorkspaceTabsReady();
      };
      try {
        const { res, status } = await previewRequest(controller, STATUS_TIMEOUT_MS, async (signal) => {
          const res = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/status`, { method: "POST", signal, headers: reason === "stream" ? undefined : { "X-Studio-Preview": "open" } });
          const status = (await res.json().catch(() => ({}))) as AppRuntimeStatus;
          return { res, status };
        });
        if (!ownsStatus()) return;
        if (publishInFlightRef.current === "releasing") {
          if (res.ok && status.state === "active" && status.sessionId === runtimeSidRef.current &&
              status.previewUrl && /^https?:\/\//.test(status.previewUrl)) {
            showVerifiedPreview(status.previewUrl, status.sessionId);
          } else {
            schedulePreviewStatusPoll(2_500);
          }
          return;
        }
        if (beforeFirstPreview() && !turnCancellationPendingRef.current &&
            (state.pendingRequestRef.current || !res.ok || status.state === "expired" || status.state === "stale")) return;

        // A pending decision is owned by its stream. A preview probe may
        // attach the current runtime but must not detach or replace the turn.
        const waiting = pendingTurn();
        if (waiting) {
          const matching = !status.activeTurnId || status.activeTurnId === waiting;
          const live = res.ok && matching && status.state === "active";
          if (!runtimeSidRef.current && status.sessionId && (live || (res.ok && status.activeTurnId === waiting && status.activeTurn))) {
            runtimeSidRef.current = status.sessionId;
            setRuntimeSid(status.sessionId);
          }
          if (live && status.previewUrl && /^https?:\/\//.test(status.previewUrl)) {
            turnHadVerifiedPreviewRef.current.set(waiting, true);
            showVerifiedPreview(status.previewUrl, status.sessionId);
          } else {
            setIsRestoring(false);
            if (res.ok && matching && (status.state === "starting-preview" || status.state === "building")) schedulePreviewStatusPoll(2_500);
          }
          return;
        }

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
          if (pendingRestoreRef.current === generation) {
            schedulePreviewStatusPoll(2_500);
            return;
          }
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
          showVerifiedPreview(status.previewUrl, status.sessionId);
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
        if (!ownsStatus()) return;
        if (publishInFlightRef.current === "releasing") {
          schedulePreviewStatusPoll(2_500);
          return;
        }
        if (pendingTurn()) {
          // Release the initial spinner on a stalled probe. Retry status
          // once without restoring a sandbox or losing the approval.
          setIsRestoring(false);
          if (reason !== "poll") schedulePreviewStatusPoll(2_500);
          return;
        }
        if (loadingRef.current || activeTurnIdRef.current || postInFlightRef.current ||
            (!getSavedSnapshotRestoreRef() && !verifiedPreviewRef.current)) return;
        failPreview(controller.signal.reason?.name === "TimeoutError" ? "timeout" : "health");
      } finally {
        if (statusRequest.current === controller) statusRequest.current = null;
      }
    },
    [
      clearPreviewRecoveryError,
      failPreview,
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

  return { checkPreviewRuntime, slowRestore, stopPreviewWait };
}
