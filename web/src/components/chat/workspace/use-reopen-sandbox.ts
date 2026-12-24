import { useCallback, useLayoutEffect, useRef } from "react";
import { previewRequest, STATUS_TIMEOUT_MS, RESTORE_TIMEOUT_MS } from "./preview-request";
import { apiFetch } from "@/lib/apiUrl";
import { readStudioRestoreResponse } from "@/lib/studioEventStream";
import { studioPreviewLoadingCopy } from "@/lib/studioLivePhase";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import { type AppRuntimeStatus, UI_LANGUAGE, resolvePreviewSnapshotUnavailableMessage } from "./studio-runtime";

export function useReopenSandbox(
  state: ReturnType<typeof useSessionState> & ReturnType<typeof useWorkspaceState> & ReturnType<typeof usePreviewState> & ReturnType<typeof useTurnState>
) {
  const {
    sid,
    sidRef,
    restoreSidRef,
    reopenInFlightRef,
    previewOperationSeqRef,
    loadingRef,
    dispatchLifecycle,
    raiseLocalProblem,
    clearStudioProblems,
    activeTurnIdRef,
    builtAgentRef,
    getSavedSnapshotRestoreRef,
    setPhase,
    setPreviewRuntimePhase,
    setPreviewVersion,
    previewStatusSeqRef,
    setIsRestoring,
    setRuntimeSid,
    runtimeSidRef,
    setRuntimeState,
    setPreviewUrlPendingLoad,
    keepWorkspaceTabsReady,
    lastPreviewBootPhase,
    ensureBuiltAgentForUrl,
    lastEventIdRef,
    setFollowBuildStream,
    schedulePreviewStatusPoll,
    clearPreviewStatusPoll,
    setSystemNotice,
    showSnapshotRestoreUnavailable,
  } = state;

  const requestRef = useRef<AbortController | null>(null);
  const pendingRestoreRef = useRef<number | null>(null);
  const cancelRestore = useCallback(() => {
    previewOperationSeqRef.current += 1;
    pendingRestoreRef.current = null;
    reopenInFlightRef.current = null;
    requestRef.current?.abort();
    requestRef.current = null;
  }, [previewOperationSeqRef, reopenInFlightRef]);
  useLayoutEffect(() => cancelRestore, [cancelRestore, sid]);
  useLayoutEffect(() => {
    if (state.loading) cancelRestore();
  }, [state.loading, cancelRestore]);

  // Acquire the slot before preflight. Neither a second click nor a status
  // poll may issue a competing POST while the first request is pending.
  const reopenSandbox = useCallback(
    async () => {
      const restoreSid = restoreSidRef.current;
      if (!restoreSid || reopenInFlightRef.current !== null || pendingRestoreRef.current === previewOperationSeqRef.current) return;
      // An accepted/running build owns runtime recovery. A stale iframe error or
      // restore callback may not start a second restore and detach its SSE.
      if (loadingRef.current || activeTurnIdRef.current) return;
      const currentBuildSessionId = sidRef.current || sid;
      if (currentBuildSessionId && restoreSid === currentBuildSessionId && !getSavedSnapshotRestoreRef()) {
        restoreSidRef.current = null;
        showSnapshotRestoreUnavailable();
        return;
      }
      const appRef = currentBuildSessionId || restoreSid;
      const previewOperationId = ++previewOperationSeqRef.current;
      const controller = new AbortController();
      requestRef.current = controller;
      const ownsRestore = () =>
        previewOperationId === previewOperationSeqRef.current &&
        (sidRef.current || sid || restoreSid) === appRef &&
        !loadingRef.current && !activeTurnIdRef.current;
      reopenInFlightRef.current = previewOperationId;
      previewStatusSeqRef.current += 1;
      clearPreviewStatusPoll();
      restoreSidRef.current = null;
      setFollowBuildStream(false);
      clearStudioProblems("preview");
      dispatchLifecycle({ type: "preview-state", preview: { runtime: "restoring", document: "loading", verification: "unknown" } });
      // Flip the right pane to the restoring spinner immediately. Point the
      // iframe at port 3000 only after restore finishes.
      setIsRestoring(true);
      setPreviewRuntimePhase(undefined);
      const bootLine = "Opening sandbox + restoring source…";
      lastPreviewBootPhase.current = bootLine;
      setPhase(bootLine);
      setSystemNotice(bootLine);
      let restorationPending = false;
      try {
        const { liveStatus, ok } = await previewRequest(controller, STATUS_TIMEOUT_MS, async (signal) => {
          const response = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/status`, { method: "POST", signal, headers: { "X-Studio-Preview": "open" } });
          return { liveStatus: (await response.json()) as AppRuntimeStatus, ok: response.ok };
        });
        if (!ownsRestore()) return;
        if (ok && (liveStatus.activeTurn || ["deploying", "starting-preview", "building"].includes(liveStatus.state ?? ""))) {
          restorationPending = true;
          schedulePreviewStatusPoll(1_000);
          return;
        }
        if (
          ok &&
          liveStatus.previewUrl &&
          /^https?:\/\//.test(liveStatus.previewUrl) &&
          !["stale", "expired", "deploying", "starting-preview", "building"].includes(liveStatus.state ?? "")
        ) {
          restoreSidRef.current = null;
          if (liveStatus.sessionId && liveStatus.sessionId !== runtimeSidRef.current) {
            runtimeSidRef.current = liveStatus.sessionId;
            setRuntimeSid(liveStatus.sessionId);
          }
          state.verifiedPreviewRef.current = true;
          setPreviewUrlPendingLoad(liveStatus.previewUrl, { forcePending: true });
          ensureBuiltAgentForUrl(liveStatus.previewUrl, {
            id: liveStatus.sessionId ?? builtAgentRef.current?.id ?? appRef,
          });
          keepWorkspaceTabsReady();
          return;
        }
        const result = await previewRequest(controller, RESTORE_TIMEOUT_MS, async (signal) => {
          const res = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/runtime/restore`, {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
            body: JSON.stringify(restoreSid === appRef ? {} : { restoreFromSid: restoreSid }),
          });
          signal.throwIfAborted();
          return readStudioRestoreResponse(res, (runtimePhase) => {
            if (!ownsRestore() || signal.aborted) return;
            setPreviewRuntimePhase(runtimePhase);
            lastPreviewBootPhase.current = studioPreviewLoadingCopy(undefined, UI_LANGUAGE, "environment", runtimePhase).detail;
          });
        });
        if (!ownsRestore()) return;
        if (!result.ok) {
          const d = result.data as {
            code?: string;
            error?: unknown;
            message?: unknown;
            diagnosticId?: unknown;
            details?: { guidance?: unknown };
          };
          if (d.code === "PREVIEW_RESTORE_IN_PROGRESS" || d.code === "PREVIEW_RESTORE_SUPERSEDED") {
            // The server owns this restore or handed it to another build.
            // Observe status without replaying the POST.
            pendingRestoreRef.current = previewOperationId;
            restorationPending = true;
            schedulePreviewStatusPoll(1_000);
            return;
          }
          if (d.code === "PREVIEW_SNAPSHOT_NOT_FOUND") {
            showSnapshotRestoreUnavailable(resolvePreviewSnapshotUnavailableMessage(d));
            return;
          }
          raiseLocalProblem({
            code: d.code || "PREVIEW_RESTORE_FAILED",
            diagnosticId: typeof d.diagnosticId === "string" ? d.diagnosticId : undefined,
            owner: "preview",
            surface: "preview",
            title: "Preview restore failed",
            message: "The preview environment did not restore. Try again. If it fails again, copy diagnostics.",
            action: "retry-preview",
          });
          dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", document: "unavailable", verification: "incomplete" } });
          return;
        }
        const restored = result.data as { sourceOnly?: boolean; sessionId?: string; previewUrl?: string; state?: string } | null;
        const runtimeSid = restored?.sessionId?.trim();
        const previewUrl = restored?.previewUrl?.trim();
        setPreviewRuntimePhase("loading-preview");
        if (!runtimeSid || !previewUrl || !/^https?:\/\//.test(previewUrl)) {
          raiseLocalProblem({
            code: "PREVIEW_RESTORE_INVALID_RESPONSE",
            owner: "preview",
            surface: "preview",
            title: "Preview restore failed",
            message: "Reopen failed: preview runtime response was incomplete",
            action: "retry-preview",
          });
          dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", document: "unavailable", verification: "incomplete" } });
          return;
        }
        if (runtimeSid !== runtimeSidRef.current) {
          lastEventIdRef.current = 0;
          setRuntimeState((prev) => (prev.lastEventId === 0 ? prev : { ...prev, lastEventId: 0 }));
        }
        runtimeSidRef.current = runtimeSid;
        setRuntimeSid(runtimeSid);
        // A successful server restore is also a source of a usable prior
        // runtime for the next turn. It does not complete the next build.
        if (restored?.sourceOnly) state.setSourceOnlyPreview(true);
        state.verifiedPreviewRef.current = true;
        setPreviewUrlPendingLoad(previewUrl, { forcePending: true });
        ensureBuiltAgentForUrl(previewUrl, { id: builtAgentRef.current?.id ?? runtimeSid });
        keepWorkspaceTabsReady();
        setPreviewVersion((version) => version + 1);
        dispatchLifecycle({ type: "preview-state", preview: { runtime: "starting", document: "loading", verification: "unknown" } });
      } catch {
        if (!ownsRestore()) return;
        const timedOut = controller.signal.reason?.name === "TimeoutError";
        raiseLocalProblem({
          code: timedOut ? "PREVIEW_RESTORE_TIMEOUT" : "PREVIEW_RESTORE_FAILED",
          owner: "preview",
          surface: "preview",
          title: "Preview restore failed",
          message: timedOut
            ? "Preview is taking too long. Retry to check the existing environment."
            : "The restore request did not finish. Check your network and try again.",
          action: "retry-preview",
        });
        dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", document: "unavailable", verification: "incomplete" } });
      } finally {
        // Only the operation that acquired the restore slot may release it. A
        // superseded response cannot unlock a newer restore coordinator.
        if (reopenInFlightRef.current === previewOperationId) reopenInFlightRef.current = null;
        if (requestRef.current === controller) requestRef.current = null;
        if (ownsRestore() && !restorationPending) {
          setIsRestoring(false);
          setPhase("");
          setSystemNotice("");
        }
      }
    },
    [
      ensureBuiltAgentForUrl,
      clearStudioProblems,
      clearPreviewStatusPoll,
      getSavedSnapshotRestoreRef,
      keepWorkspaceTabsReady,
      raiseLocalProblem,
      schedulePreviewStatusPoll,
      setPreviewUrlPendingLoad,
      showSnapshotRestoreUnavailable,
      sid,
      UI_LANGUAGE,
    ]
  );
  return { reopenSandbox, cancelRestore, pendingRestoreRef };
}
