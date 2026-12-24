import { useCallback } from "react";
import type { useSessionState } from "./use-session-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useReopenSandbox } from "./use-reopen-sandbox";

export function usePreviewRetry(
  state: ReturnType<typeof useSessionState> & ReturnType<typeof usePreviewState> & ReturnType<typeof useTurnState> & ReturnType<typeof useReopenSandbox>
) {
  const {
    restoreSidRef,
    reopenInFlightRef,
    previewRetryInFlightRef,
    loadingRef,
    dispatchLifecycle,
    clearPreviewRecoveryError,
    activeTurnIdRef,
    getSavedSnapshotRestoreRef,
    setPhase,
    streamRecoverUntilRef,
    sandboxRecoverAttemptsRef,
    setIsRestoring,
    lastPreviewBootPhase,
    streamReconnectAttemptsRef,
    postInFlightRef,
    showSnapshotRestoreUnavailable,
    reopenSandbox,
  } = state;
  const retryPreviewRecovery = useCallback(() => {
    // Do not clear the visible error or reset budgets until this click can
    // acquire recovery. The accepted build remains the runtime owner.
    if (loadingRef.current || activeTurnIdRef.current || postInFlightRef.current || reopenInFlightRef.current !== null || previewRetryInFlightRef.current)
      return;
    const restoreRef = getSavedSnapshotRestoreRef();
    if (!restoreRef) {
      showSnapshotRestoreUnavailable();
      return;
    }
    sandboxRecoverAttemptsRef.current = 0;
    streamReconnectAttemptsRef.current = 0;
    streamRecoverUntilRef.current = 0;
    previewRetryInFlightRef.current = true;
    clearPreviewRecoveryError();
    setIsRestoring(true);
    setPhase("Connecting to sandbox…");
    lastPreviewBootPhase.current = "Connecting to sandbox…";
    dispatchLifecycle({ type: "preview-state", preview: { runtime: "restoring", verification: "unknown" } });
    restoreSidRef.current = restoreRef;
    void reopenSandbox().finally(() => {
      previewRetryInFlightRef.current = false;
    });
  }, [clearPreviewRecoveryError, getSavedSnapshotRestoreRef, reopenSandbox, showSnapshotRestoreUnavailable]);

  return { retryPreviewRecovery };
}
