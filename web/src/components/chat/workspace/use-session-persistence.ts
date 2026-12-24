import { useEffect } from "react";
import { prepareStudioPersistedHistory } from "@/lib/studioRecovery";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useReopenSandbox } from "./use-reopen-sandbox";
import { type SessionSnapshot, saveSessionRemoteDebounced, flushSessionRemote } from "./session-persistence";

export function useSessionPersistence(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useReopenSandbox>
) {
  const {
    sid,
    bootstrapped,
    restoreSidRef,
    loading,
    history,
    builtAgent,
    getSavedSnapshotRestoreRef,
    runtimeSid,
    runtimeSidRef,
    persistedRuntimeState,
    hasPersistableSession,
    lastEventIdRef,
    pageUnloadRef,
    reopenSandbox,
  } = state; /* Persist session to DB (/api/session/:sid) for cross-device continuity. */
  useEffect(() => {
    if (!sid || !bootstrapped.current) return;
    if (!hasPersistableSession) return;
    const snap: SessionSnapshot = {
      history: prepareStudioPersistedHistory(history),
      builtAgent,
      buildType: "app",
      runtimeSid,
      runtimeState: {
        ...persistedRuntimeState,
        lastEventId: Math.max(persistedRuntimeState.lastEventId ?? 0, lastEventIdRef.current || 0) || null,
      },
    };
    saveSessionRemoteDebounced(sid, snap);
  }, [sid, history, builtAgent, runtimeSid, persistedRuntimeState, hasPersistableSession]);

  /* Flush remote save on unload — otherwise a refresh mid-turn drops the
     last agent bubble that was still inside the debounce window. */
  useEffect(() => {
    const onBeforeUnload = () => {
      pageUnloadRef.current = true;
      void flushSessionRemote();
    };
    const onPageHide = () => {
      pageUnloadRef.current = true;
      void flushSessionRemote();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        void flushSessionRemote();
        return;
      }

      pageUnloadRef.current = false;
      if (!runtimeSidRef.current && !loading) {
        const restoreRef = getSavedSnapshotRestoreRef();
        if (restoreRef) {
          restoreSidRef.current = restoreRef;
          void reopenSandbox();
        }
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [getSavedSnapshotRestoreRef, loading, reopenSandbox]);
}
