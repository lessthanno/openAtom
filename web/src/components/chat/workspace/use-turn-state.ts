import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from "react";
import type { Decision } from "@atoms-demo/decision-primitive";
import type { StudioEditorTab } from "@/lib/studioUrl";
import { studioFileActivityPhase } from "@/lib/studioLivePhase";
import { deriveStudioLifecycleView } from "@/lib/studioLifecycle";
import { type WebStudioProps, type FileMeta, type SendOptions, type ChatMsg } from "./session-data";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import { type RuntimeStreamState, type PreviewFileActivity, isHttpUrl, SNAPSHOT_RESTORE_UNAVAILABLE_MESSAGE, normalizePreviewFilePath } from "./studio-runtime";
import { buildPersistedRuntimeState, saveSessionRemoteDebounced, flushSessionRemote } from "./session-persistence";
import { useMessageUpdates } from "./use-message-updates";

export function useTurnState(
  state: WebStudioProps & { initialTab: StudioEditorTab } & ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState>
) {
  const {
    serverSnapshot,
    sidRef,
    bootstrapped,
    loading,
    setLoading,
    loadingRef,
    dispatchLifecycle,
    lifecycleRef,
    lifecycleView,
    raiseLocalProblem,
    history,
    historyRef,
    cancelledTurnIdsRef,
    builtAgentRef,
    setPhase,
    publishInFlightRef,
    deployCancelInFlightRef,
    streamRecoverUntilRef,
    sandboxRecoverAttemptsRef,
    previewStatusSeqRef,
    setIframeUrl,
    previewReady,
    setPreviewReady,
    previewReadyRef,
    displayedPreviewUrlRef,
    hydratingEditor,
    setIsRestoring,
    setIsResumingLiveRun,
    runtimeSidRef,
    runtimeStateRef,
    iframeUrlRef,
  } = state;
  const lastEventIdRef = useRef<number>(0);
  // Pending requestId from the most recent agent_question (needed for /respond).
  const pendingRequestRef = useRef<string | null>(null);
  const [pendingDecisions, setPendingDecisions] = useState<Decision[]>([]);
  const decisionRequestIdsRef = useRef<Map<string, string>>(new Map());
  const streamStateRef = useRef<RuntimeStreamState>("stopped");
  // Preview runtime lifecycle is independent from an agent turn. Keep the
  // persistent build stream closed after a completed task; enable it only
  // when a POST accepted a new turn or /status confirms a live turn during
  // page-refresh recovery.
  const [followBuildStream, setFollowBuildStream] = useState(false);
  const [turnCancellationPending, setTurnCancellationPending] = useState(false);
  const turnCancellationPendingRef = useRef(false);
  const cancellationTurnIdRef = useRef<string | null>(null);
  const setTurnCancellationPendingState = useCallback((pending: boolean) => {
    turnCancellationPendingRef.current = pending;
    setTurnCancellationPending(pending);
  }, []);
  const streamReconnectTimerRef = useRef<number | null>(null);
  const streamReconnectAttemptsRef = useRef(0);
  const MAX_STREAM_RECONNECT_ATTEMPTS = 4;
  // How many times we've auto-reopened the sandbox after a "session not found"
  // stream error in this mount. Hard-capped so a sandbox that never comes alive
  // (e.g. E2B at the concurrency quota) doesn't loop forever spawning a fresh
  // sandbox every couple seconds. Reset to 0 once a sandbox is confirmed alive.
  const MAX_SANDBOX_RECOVER_ATTEMPTS = 1;
  // Live terminal-style log of what harness is doing right now.
  const [logLines, setLogLines] = useState<string[]>([]);
  const [previewFiles, setPreviewFiles] = useState<PreviewFileActivity[]>([]);
  // Code tab state: list of generated files + currently selected file content.
  const [codeFiles, setCodeFiles] = useState<FileMeta[]>([]);
  const [codeSelected, setCodeSelected] = useState<string | null>(null);
  const [codeContent, setCodeContent] = useState<string | null>(null);
  const [fileSheetOpen, setFileSheetOpen] = useState(false);
  const [postInFlight, setPostInFlight] = useState(false);
  const postInFlightRef = useRef(false);
  useEffect(() => {
    postInFlightRef.current = postInFlight;
  }, [postInFlight]);
  // A Studio turn remains active across POST acceptance, SSE reconnects, and
  // live-run recovery. `loading` alone briefly drops between those phases and
  // used to re-enable the composer while the same task was still running.
  const composerBusy = lifecycleView.composerBusy;
  const lastSentRef = useRef<string>("");
  const [lastSent, setLastSent] = useState("");
  const sendRef = useRef<((text?: string, options?: SendOptions) => Promise<void>) | null>(null);
  const reopenSandboxRef = useRef<(() => Promise<void>) | null>(null);
  const previewStatusPollRef = useRef<number | null>(null);
  const activityEventSeqRef = useRef(0);
  const pendingCompletionSummariesRef = useRef<Map<string, string>>(new Map());
  const persistCurrentSessionImmediately = useCallback((terminalHistory: ChatMsg[]): Promise<void> => {
    const currentSid = sidRef.current;
    if (!currentSid || !bootstrapped.current) return Promise.resolve();
    const currentBuiltAgent = builtAgentRef.current;
    const currentRuntimeState = buildPersistedRuntimeState(runtimeStateRef.current, terminalHistory, currentBuiltAgent);
    saveSessionRemoteDebounced(
      currentSid,
      {
        history: terminalHistory,
        builtAgent: currentBuiltAgent,
        buildType: "app",
        runtimeSid: runtimeSidRef.current,
        runtimeState: {
          ...currentRuntimeState,
          lastEventId: Math.max(currentRuntimeState.lastEventId ?? 0, lastEventIdRef.current || 0) || null,
        },
      },
      0
    );
    return flushSessionRemote();
  }, []);
  const checkPreviewRuntimeRef = useRef<((reason?: "mount" | "manual" | "poll" | "stream") => Promise<void>) | null>(null);
  const autoSent = useRef(false);
  // One-shot guard: when the user opens Code tab on a session whose sandbox
  // was recycled (runtimeSessionId null, deploy URL stable so bootstrap
  // skipped auto-reopen), we reopen it exactly once. Avoids an infinite
  // reopen/fetch loop if the restore itself fails.
  const codeReopenRef = useRef(false);
  const pageUnloadRef = useRef(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const conversationScrollRef = useRef<HTMLDivElement>(null);
  const conversationContentRef = useRef<HTMLDivElement>(null);
  const followConversationTailRef = useRef(true);
  const previousConversationScrollTopRef = useRef(0);
  const conversationScrollFrameRef = useRef<number | null>(null);
  const programmaticConversationScrollRef = useRef(false);
  const clearStreamReconnectTimer = useCallback(() => {
    if (streamReconnectTimerRef.current !== null) {
      window.clearTimeout(streamReconnectTimerRef.current);
      streamReconnectTimerRef.current = null;
    }
  }, []);
  const clearPreviewStatusPoll = useCallback(() => {
    if (previewStatusPollRef.current !== null) {
      window.clearTimeout(previewStatusPollRef.current);
      previewStatusPollRef.current = null;
    }
  }, []);
  const schedulePreviewStatusPoll = useCallback(
    (delayMs: number) => {
      clearPreviewStatusPoll();
      previewStatusPollRef.current = window.setTimeout(() => {
        previewStatusPollRef.current = null;
        void checkPreviewRuntimeRef.current?.("poll");
      }, delayMs);
    },
    [clearPreviewStatusPoll]
  );

  const finalMetaRef = useRef<{ name?: string; description?: string }>({});
  const [, setSystemNotice] = useState<string>("");
  const settleInterruptedPreview = useCallback(() => {
    if (publishInFlightRef.current || deployCancelInFlightRef.current) return;
    previewStatusSeqRef.current += 1;
    clearPreviewStatusPoll();
    setIsRestoring(false);
    setPhase("");
    setSystemNotice("");
    // Stop settles generation, not runtime readiness. Keep a retained document
    // inert, but never strand it without an explicit recovery action.
    if (
      previewReadyRef.current ||
      !isHttpUrl(iframeUrlRef.current) ||
      displayedPreviewUrlRef.current !== iframeUrlRef.current ||
      deriveStudioLifecycleView(lifecycleRef.current).previewProblem
    )
      return;
    raiseLocalProblem({
      code: "PREVIEW_INTERRUPTED",
      owner: "preview",
      surface: "preview",
      title: "Preview paused",
      message: "Preview was not ready when this run ended. Reconnect without regenerating.",
      action: "retry-preview",
    });
  }, [clearPreviewStatusPoll, raiseLocalProblem]);
  // A lost connection is neither a failed build nor an instruction to
  // regenerate. Let the user reload the authoritative session first.
  const releaseDisconnectedTurn = useCallback(() => {
    const attempt = lifecycleRef.current.attempt;
    if (state.lastBuildTerminalRef.current || postInFlightRef.current || turnCancellationPendingRef.current ||
        (attempt.execution !== "running" && attempt.execution !== "awaiting-user" && !loadingRef.current)) return;
    clearPreviewStatusPoll();
    previewStatusSeqRef.current += 1;
    state.activeTurnIdRef.current = null;
    state.activeTurnStartedAtRef.current = null;
    state.setActiveTurnStartedAt(null);
    setFollowBuildStream(false);
    setIsResumingLiveRun(false);
    setLoading(false);
    setIsRestoring(false);
    setPhase("");
    setSystemNotice("");
    dispatchLifecycle({ type: "attempt-execution", execution: "idle", turnId: attempt.turnId });
    raiseLocalProblem({
      code: "BUILD_STREAM_INTERRUPTED",
      owner: "transport",
      surface: "composer",
      title: "Build connection interrupted",
      message: "The connection was lost. Reload to check the latest conversation before sending again.",
      action: "reload",
    });
  }, [clearPreviewStatusPoll, raiseLocalProblem]);
  const showSnapshotRestoreUnavailable = useCallback(
    (message = SNAPSHOT_RESTORE_UNAVAILABLE_MESSAGE) => {
      // A delayed preview health check from the previous runtime may finish
      // after a new build has already started. It must never overwrite the
      // active turn with the stale "no snapshot" state.
      if (loadingRef.current || postInFlightRef.current) return;
      sandboxRecoverAttemptsRef.current = 0;
      streamRecoverUntilRef.current = 0;
      setIsRestoring(false);
      setIsResumingLiveRun(false);
      setLoading(false);
      setPhase("");
      setSystemNotice("");
      if (!state.getSavedSnapshotRestoreRef() && !state.verifiedPreviewRef.current) return;
      dispatchLifecycle({ type: "preview-state", preview: { runtime: "failed", document: "unavailable", verification: "incomplete" } });
      raiseLocalProblem({
        code: "PREVIEW_SNAPSHOT_UNAVAILABLE",
        owner: "preview",
        surface: "preview",
        title: "Preview cannot be restored",
        message,
        action: "none",
      });
    },
    [raiseLocalProblem]
  );
  const upsertPreviewFile = useCallback((rawPath: string, status: "pending" | "done") => {
    const path = normalizePreviewFilePath(rawPath);
    if (!path || path === "/") return;
    setPhase((current) => studioFileActivityPhase(current, path, status));
    setPreviewFiles((prev) => {
      const idx = prev.findIndex((entry) => entry.path === path);
      if (idx >= 0) {
        const next = [...prev];
        const current = next[idx]!;
        next[idx] = {
          ...current,
          status,
        };
        return next;
      }
      return [...prev, { path, status }];
    });
  }, []);
  const displayHistory = useMemo<ChatMsg[]>(() => {
    if (history.length > 0) return history;
    if (loading) {
      const loadingHistory: ChatMsg[] = [];
      const pendingUser = lastSent.trim();
      if (pendingUser) {
        loadingHistory.push({
          role: "user",
          content: pendingUser,
        });
      }
      return loadingHistory;
    }
    return [];
  }, [history, lastSent, loading]);
  const showConversationSkeleton = hydratingEditor && !serverSnapshot && displayHistory.length === 0;
  useLayoutEffect(() => {
    const persistedBuiltUrl = serverSnapshot?.builtAgent?.url ?? "";
    const hasStableBuiltUrl = Boolean(persistedBuiltUrl && !/\.e2b\.app\b/.test(persistedBuiltUrl));
    if (!hasStableBuiltUrl) return;
    if (iframeUrlRef.current && /\.e2b\.app\b/.test(iframeUrlRef.current)) return;
    iframeUrlRef.current = "/";
    setIframeUrl("/");
    setPreviewReady(false);
  }, [serverSnapshot?.builtAgent?.url]);

  const { patchAgentMsg, upsertToolCall } = useMessageUpdates(state, activityEventSeqRef);

  const rememberCancelledTurnId = (turnId: string | null | undefined) => {
    const id = turnId?.trim();
    if (id) cancelledTurnIdsRef.current.add(id);
  };

  const isAbandonedCancelledTurn = (turnId?: string | null) => {
    if (lifecycleRef.current.attempt.execution === "cancelled") return true;
    const id = turnId?.trim();
    if (id && cancelledTurnIdsRef.current.has(id)) return true;
    return Boolean(id && historyRef.current.some((message) => message.role === "assistant" && message.turnId === id && message.turnStatus === "cancelled"));
  };

  return {
    lastEventIdRef,
    pendingRequestRef,
    pendingDecisions,
    setPendingDecisions,
    decisionRequestIdsRef,
    streamStateRef,
    followBuildStream,
    setFollowBuildStream,
    turnCancellationPending,
    turnCancellationPendingRef,
    cancellationTurnIdRef,
    setTurnCancellationPendingState,
    streamReconnectTimerRef,
    streamReconnectAttemptsRef,
    MAX_STREAM_RECONNECT_ATTEMPTS,
    MAX_SANDBOX_RECOVER_ATTEMPTS,
    logLines,
    setLogLines,
    previewFiles,
    setPreviewFiles,
    codeFiles,
    setCodeFiles,
    codeSelected,
    setCodeSelected,
    codeContent,
    setCodeContent,
    fileSheetOpen,
    setFileSheetOpen,
    postInFlight,
    setPostInFlight,
    postInFlightRef,
    composerBusy,
    lastSentRef,
    setLastSent,
    sendRef,
    reopenSandboxRef,
    activityEventSeqRef,
    pendingCompletionSummariesRef,
    persistCurrentSessionImmediately,
    checkPreviewRuntimeRef,
    autoSent,
    codeReopenRef,
    pageUnloadRef,
    taRef,
    conversationScrollRef,
    conversationContentRef,
    followConversationTailRef,
    previousConversationScrollTopRef,
    conversationScrollFrameRef,
    programmaticConversationScrollRef,
    clearStreamReconnectTimer,
    clearPreviewStatusPoll,
    schedulePreviewStatusPoll,
    finalMetaRef,
    setSystemNotice,
    settleInterruptedPreview,
    releaseDisconnectedTurn,
    showSnapshotRestoreUnavailable,
    upsertPreviewFile,
    displayHistory,
    showConversationSkeleton,
    patchAgentMsg,
    upsertToolCall,
    rememberCancelledTurnId,
    isAbandonedCancelledTurn,
  };
}
