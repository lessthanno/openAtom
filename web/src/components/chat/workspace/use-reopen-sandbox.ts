import { useCallback } from "react";
import { apiFetch } from "@/lib/apiUrl";
import { readStudioRestoreResponse } from "@/lib/studioEventStream";
import { studioPreviewLoadingCopy } from "@/lib/studioLivePhase";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import { type AppRuntimeStatus, UI_LANGUAGE, resolvePreviewSnapshotUnavailableMessage } from "./studio-runtime";
import { VERSION_RESTORE_REFUSALS } from "../WebStudio";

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
    toast,
    setPreviewVersion,
    previewStatusSeqRef,
    previewReadyRef,
    setIsRestoring,
    setRuntimeSid,
    runtimeSidRef,
    setRuntimeState,
    iframeUrlRef,
    setPreviewUrlPendingLoad,
    keepWorkspaceTabsReady,
    lastPreviewBootPhase,
    ensureBuiltAgentForUrl,
    lastEventIdRef,
    setFollowBuildStream,
    schedulePreviewStatusPoll,
    setSystemNotice,
    showSnapshotRestoreUnavailable,
  } = state;

  /* Reopen Preview runtime without creating an agent turn. This endpoint is
     deliberately REST/JSON rather than build SSE: E2B lifecycle must not
     mutate Completed chat history, elapsed time, or Working state. */
  const reopenSandbox = useCallback(
    async (versionId?: string) => {
      const restoreSid = versionId ?? restoreSidRef.current;
      if (!restoreSid) return;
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
      const preflightGeneration = previewOperationSeqRef.current;
      // A chosen version must replace the running preview, so a healthy one is no reason to stop.
      if (!versionId)
        try {
          const liveRes = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/status`, { method: "POST" });
          const liveStatus = (await liveRes.json().catch(() => ({}))) as AppRuntimeStatus;
          if (preflightGeneration !== previewOperationSeqRef.current || loadingRef.current || activeTurnIdRef.current) return;
          if (
            liveRes.ok &&
            liveStatus.previewUrl &&
            /^https?:\/\//.test(liveStatus.previewUrl) &&
            !["stale", "expired", "deploying", "starting-preview"].includes(liveStatus.state ?? "")
          ) {
            restoreSidRef.current = null;
            if (liveStatus.sessionId && liveStatus.sessionId !== runtimeSidRef.current) {
              runtimeSidRef.current = liveStatus.sessionId;
              setRuntimeSid(liveStatus.sessionId);
            }
            setPreviewUrlPendingLoad(liveStatus.previewUrl, { forcePending: true });
            ensureBuiltAgentForUrl(liveStatus.previewUrl, {
              id: liveStatus.sessionId ?? builtAgentRef.current?.id ?? appRef,
            });
            keepWorkspaceTabsReady();
            return;
          }
        } catch {
          // Fall through to a full restore when status is unavailable.
        }
      if (preflightGeneration !== previewOperationSeqRef.current || loadingRef.current || activeTurnIdRef.current || reopenInFlightRef.current !== null) {
        return;
      }
      const previewOperationId = ++previewOperationSeqRef.current;
      reopenInFlightRef.current = previewOperationId;
      previewStatusSeqRef.current += 1;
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
        const restorePath = versionId ? `versions/${encodeURIComponent(versionId)}/restore` : "runtime/restore";
        const res = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/${restorePath}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify(versionId || restoreSid === appRef ? {} : { restoreFromSid: restoreSid }),
        });
        if (previewOperationId !== previewOperationSeqRef.current) return;
        const result = await readStudioRestoreResponse(res, (runtimePhase) => {
          if (previewOperationId !== previewOperationSeqRef.current || loadingRef.current || activeTurnIdRef.current) return;
          setPreviewRuntimePhase(runtimePhase);
          lastPreviewBootPhase.current = studioPreviewLoadingCopy(undefined, UI_LANGUAGE, "environment", runtimePhase).detail;
        });
        if (previewOperationId !== previewOperationSeqRef.current) return;
        if (!result.ok) {
          const d = result.data as {
            code?: string;
            error?: unknown;
            message?: unknown;
            diagnosticId?: unknown;
            details?: { guidance?: unknown };
          };
          if (d.code === "PREVIEW_RESTORE_IN_PROGRESS") {
            restorationPending = true;
            setPhase("Opening sandbox + restoring source…");
            setSystemNotice("Opening sandbox + restoring source…");
            schedulePreviewStatusPoll(1_000);
            return;
          }
          if (d.code === "PREVIEW_RESTORE_SUPERSEDED") {
            restorationPending = true;
            // A user instruction has taken ownership of the runtime. This is a
            // successful handoff, not a conversation or Preview failure; the
            // build stream will publish the replacement Preview when it is ready.
            clearStudioProblems("preview");
            if (loadingRef.current || activeTurnIdRef.current) setFollowBuildStream(true);
            dispatchLifecycle({ type: "preview-state", preview: { runtime: "starting", document: "loading", verification: "unknown" } });
            return;
          }
          if (d.code && VERSION_RESTORE_REFUSALS[d.code]) {
            // Refused before anything changed, so the running preview is still valid.
            toast?.danger(VERSION_RESTORE_REFUSALS[d.code]);
            if (iframeUrlRef.current) setPreviewUrlPendingLoad(iframeUrlRef.current, { forcePending: true });
            setPreviewVersion((version) => version + 1);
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
        const restored = result.data as { sessionId?: string; previewUrl?: string; state?: string } | null;
        if (previewOperationId !== previewOperationSeqRef.current) return;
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
        setPreviewUrlPendingLoad(previewUrl, { forcePending: true });
        ensureBuiltAgentForUrl(previewUrl, { id: builtAgentRef.current?.id ?? runtimeSid });
        keepWorkspaceTabsReady();
        setPreviewVersion((version) => version + 1);
        dispatchLifecycle({ type: "preview-state", preview: { runtime: "starting", document: "loading", verification: "unknown" } });
      } catch {
        if (previewOperationId !== previewOperationSeqRef.current) return;
        raiseLocalProblem({
          code: "PREVIEW_RESTORE_FAILED",
          owner: "preview",
          surface: "preview",
          title: "Preview restore failed",
          message: "The restore request did not finish. Check your network and try again.",
          action: "retry-preview",
        });
        dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", document: "unavailable", verification: "incomplete" } });
      } finally {
        // Only the operation that acquired the restore slot may release it. A
        // superseded response cannot unlock a newer restore coordinator.
        if (reopenInFlightRef.current === previewOperationId) reopenInFlightRef.current = null;
        if (previewOperationId === previewOperationSeqRef.current && !restorationPending && !previewReadyRef.current) {
          setIsRestoring(false);
          setPhase("");
          setSystemNotice("");
        }
      }
    },
    [
      ensureBuiltAgentForUrl,
      clearStudioProblems,
      getSavedSnapshotRestoreRef,
      keepWorkspaceTabsReady,
      raiseLocalProblem,
      schedulePreviewStatusPoll,
      setPreviewUrlPendingLoad,
      showSnapshotRestoreUnavailable,
      sid,
      toast,
      UI_LANGUAGE,
    ]
  );
  return { reopenSandbox };
}
