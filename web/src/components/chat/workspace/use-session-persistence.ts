import { useEffect, useEffectEvent, useRef } from "react";
import { apiFetch } from "@/lib/apiUrl";
import { deletionKey } from "@/lib/studioProjectDeletion";
import { prepareStudioPersistedHistory } from "@/lib/studioRecovery";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useReopenSandbox } from "./use-reopen-sandbox";
import { type SessionSnapshot, discardSessionSaves, saveSessionRemoteDebounced, flushSessionRemote } from "./session-persistence";

export function useSessionPersistence(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useReopenSandbox>
) {
  const {
    sid,
    router,
    bootstrapped,
    restoreSidRef,
    loading,
    isRestoring,
    previewProblem,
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
  const previousRequest = useRef<string | undefined>(undefined);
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
    // Persist both sides of a user interaction before the next stream event
    // can reset the normal ten-second debounce.
    const request = persistedRuntimeState.pendingQuestion?.requestId;
    const interactionChanged = request !== previousRequest.current;
    previousRequest.current = request;
    saveSessionRemoteDebounced(sid, snap);
    if (interactionChanged) void flushSessionRemote(sid);
  }, [sid, history, builtAgent, runtimeSid, persistedRuntimeState, hasPersistableSession]);

  const restoreIfNeeded = useEffectEvent(() => {
    if (document.hidden || runtimeSidRef.current || loading || isRestoring || previewProblem) return;
    const restoreRef = getSavedSnapshotRestoreRef();
    if (restoreRef) {
      restoreSidRef.current = restoreRef;
      void reopenSandbox();
    }
  });

  useEffect(() => {
    let pending: AbortController | undefined;
    let restore = false;
    const check = async (afterDeletion = false) => {
      if (!sid || !bootstrapped.current || (pending && !afterDeletion)) return;
      // A response requested before another tab deleted this project is stale.
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const response = await apiFetch(`/api/session/${encodeURIComponent(sid)}?exists=1`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          cache: "no-store",
        });
        if (!response.ok) return;
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (result?.session === null) {
          bootstrapped.current = false;
          discardSessionSaves(sid);
          router.replace("/");
        } else if (result?.session?.id === sid && restore) {
          restoreIfNeeded();
        }
      } catch {
        // Offline, timeouts and malformed responses say nothing about deletion.
      } finally {
        if (pending === controller) {
          pending = undefined;
          restore = false;
        }
      }
    };
    const unload = () => {
      pageUnloadRef.current = true;
      void flushSessionRemote();
    };
    const onVisibility = () => {
      if (document.hidden) {
        void flushSessionRemote();
        return;
      }
      pageUnloadRef.current = false;
      restore = true;
      void check();
    };
    const onFocus = () => {
      if (!document.hidden) void check();
    };
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) onVisibility();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === deletionKey && event.newValue === sid) void check(true);
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("beforeunload", unload);
    window.addEventListener("pagehide", unload);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      pending?.abort();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("pagehide", unload);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [sid, router, bootstrapped, pageUnloadRef]);
}
