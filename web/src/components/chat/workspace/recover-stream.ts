import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useBuildEvents } from "./use-build-events";
import type { useReopenSandbox } from "./use-reopen-sandbox";
import { type RuntimeStreamState, type RuntimeTerminalEvent, SANDBOX_RECONNECT_FAILED_MESSAGE } from "./studio-runtime";
import { toErrorString } from "./studio-errors";

export function createTerminalHandler(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useBuildEvents> &
    ReturnType<typeof useReopenSandbox>,
  stopStream: (nextState: RuntimeStreamState) => void
) {
  const {
    restoreSidRef,
    setLoading,
    dispatchLifecycle,
    raiseLocalProblem,
    getSavedSnapshotRestoreRef,
    streamRecoverUntilRef,
    sandboxRecoverAttemptsRef,
    setIsRestoring,
    setIsResumingLiveRun,
    setRuntimeState,
    lastEventIdRef,
    streamStateRef,
    setFollowBuildStream,
    MAX_SANDBOX_RECOVER_ATTEMPTS,
    showSnapshotRestoreUnavailable,
    reopenSandbox,
  } = state;
  const restoreFromTerminal = (j: RuntimeTerminalEvent) => {
    stopStream(j.restorable === false ? "stopped" : "terminal");
    setFollowBuildStream(false);
    lastEventIdRef.current = 0;
    setRuntimeState((prev) => (prev.lastEventId ? { ...prev, lastEventId: 0 } : prev));
    setIsResumingLiveRun(false);
    setLoading(false);
    setIsRestoring(false);
    state.releaseDisconnectedTurn();
    if (!getSavedSnapshotRestoreRef() && !state.verifiedPreviewRef.current) return;
    const canRestore =
      j.restorable !== false &&
      (j.code === "SESSION_EXPIRED" ||
        j.code === "STALE_RUNTIME" ||
        j.code === "RUNTIME_CLOSED" ||
        j.code === "OWNER_LOST" ||
        /session not found/i.test(toErrorString(j.error ?? j.message, "")));
    if (!canRestore) {
      const message = toErrorString(j.message ?? j.error, "The runtime connection ended.");
      raiseLocalProblem({
        code: j.code || "PREVIEW_STREAM_ENDED",
        owner: "preview",
        surface: "preview",
        title: "Preview connection ended",
        message,
        action: "retry-preview",
      });
      dispatchLifecycle({ type: "preview-state", preview: { runtime: "stale", verification: "incomplete" } });
      return;
    }
    const now = Date.now();
    if (now < streamRecoverUntilRef.current) return;
    const restoreRef = getSavedSnapshotRestoreRef();
    if (!restoreRef) {
      showSnapshotRestoreUnavailable();
      return;
    }
    if (sandboxRecoverAttemptsRef.current >= MAX_SANDBOX_RECOVER_ATTEMPTS) {
      raiseLocalProblem({
        code: "SANDBOX_RECONNECT_FAILED",
        owner: "preview",
        surface: "preview",
        title: "Preview reconnect failed",
        message: SANDBOX_RECONNECT_FAILED_MESSAGE,
        action: "retry-preview",
      });
      dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", verification: "incomplete" } });
      return;
    }
    sandboxRecoverAttemptsRef.current += 1;
    streamRecoverUntilRef.current = now + 10_000;
    restoreSidRef.current = restoreRef;
    streamStateRef.current = "restoring";
    void reopenSandbox();
  };
  return restoreFromTerminal;
}
