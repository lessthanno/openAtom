import { useCodeTabs } from "./use-code-tabs";
import { isUntitledStudioAppName } from "@/lib/studioAppTitle";
import { useSessionPersistence } from "./use-session-persistence";
import { type WebStudioProps } from "./session-data";
import { useSessionState } from "./use-session-state";
import { usePaneResize } from "./use-pane-resize";
import { useWorkspaceState } from "./use-workspace-state";
import { usePreviewState } from "./use-preview-state";
import { useTurnState } from "./use-turn-state";
import { useBuildEvents } from "./use-build-events";
import { useStudioSession } from "./use-studio-session";
import { useReopenSandbox } from "./use-reopen-sandbox";
import { usePreviewHealth } from "./use-preview-health";
import { useDeployFrames } from "./use-deploy-frames";
import { useBuildStream } from "./use-build-stream";
import { useDeployStream } from "./use-deploy-stream";
import { useConversationScroll } from "./use-conversation-scroll";
import { usePublishedAgent } from "./use-published-agent";
import { useCodeFiles } from "./use-code-files";
import { useSendPrompt } from "./use-send-prompt";
import { usePreviewRetry } from "./use-preview-retry";
import { useDecisionAnswers } from "./use-decision-answers";
import { usePublishActions } from "./use-publish-actions";
import { useCancelTurn } from "./use-cancel-turn";

export function useStudioController({ initialSid, initialTab = "preview", initialPrompt, studioBasePath, restoreFromSid, serverSnapshot }: WebStudioProps) {
  const options = { initialSid, initialTab, initialPrompt, studioBasePath, restoreFromSid, serverSnapshot };
  const sessionState = useSessionState(options);
  const paneResize = usePaneResize(sessionState);
  const workspaceState = useWorkspaceState({ ...options, ...sessionState });
  const previewState = usePreviewState({ ...options, ...sessionState, ...workspaceState });
  const turnState = useTurnState({ ...options, ...sessionState, ...workspaceState, ...previewState });
  const workspace = { ...options, ...sessionState, ...workspaceState, ...previewState, ...turnState };
  const buildEvents = useBuildEvents(workspace);
  useStudioSession(workspace);
  const reopenSandbox = useReopenSandbox(workspace);
  const runtime = { ...workspace, ...reopenSandbox };
  const previewHealth = usePreviewHealth(runtime);
  useSessionPersistence(runtime);
  const deployFrames = useDeployFrames(workspace);
  useBuildStream({ ...workspace, ...buildEvents, ...reopenSandbox });
  useDeployStream({ ...workspace, ...deployFrames });
  const conversationScroll = useConversationScroll(workspace);
  usePublishedAgent({ ...options, ...sessionState, ...workspaceState });
  const tabs = useCodeTabs(workspace);
  useCodeFiles(runtime);
  const sendPrompt = useSendPrompt({ ...workspace, ...conversationScroll });
  const previewRetry = usePreviewRetry(runtime);
  const decisionAnswers = useDecisionAnswers(workspace);
  const publishActions = usePublishActions({ ...workspace, ...deployFrames });
  const cancelTurn = useCancelTurn(workspace);
  return {
    ...tabs,
    handleStudioBack: sessionState.handleStudioBack,
    studioRootRef: sessionState.studioRootRef,
    studioBodyRef: sessionState.studioBodyRef,
    chatWidth: sessionState.chatWidth,
    chatMaxWidth: sessionState.chatMaxWidth,
    sid: sessionState.sid,
    sidRef: sessionState.sidRef,
    restoreSidRef: sessionState.restoreSidRef,
    reopenInFlightRef: sessionState.reopenInFlightRef,
    input: sessionState.input,
    setInput: sessionState.setInput,
    loading: sessionState.loading,
    loadingRef: sessionState.loadingRef,
    conversationProblem: sessionState.lifecycleView.conversationProblem,
    retryableProblem: sessionState.retryableProblem,
    error: sessionState.error,
    activeTurnIdRef: sessionState.activeTurnIdRef,
    activeTurnStartedAt: sessionState.activeTurnStartedAt,
    builtAgent:
      sessionState.builtAgent && isUntitledStudioAppName(sessionState.builtAgent.name)
        ? { ...sessionState.builtAgent, name: workspaceState.appName }
        : sessionState.builtAgent,
    phase: sessionState.phase,
    previewRuntimePhase: sessionState.previewRuntimePhase,
    chatOpen: sessionState.chatOpen,
    setChatOpen: sessionState.setChatOpen,
    applyChatWidth: paneResize.applyChatWidth,
    finishChatResize: paneResize.finishChatResize,
    handleChatResizePointerDown: paneResize.handleChatResizePointerDown,
    handleChatResizePointerMove: paneResize.handleChatResizePointerMove,
    handleChatResizeKeyDown: paneResize.handleChatResizeKeyDown,
    activeTab: workspaceState.activeTab,
    setActiveTab: workspaceState.setActiveTab,
    h5Sheet: workspaceState.h5Sheet,
    setH5Sheet: workspaceState.setH5Sheet,
    workspaceTabsReady: workspaceState.workspaceTabsReady,
    previewVersion: workspaceState.previewVersion,
    setPreviewVersion: workspaceState.setPreviewVersion,
    previewRefreshing: workspaceState.previewRefreshing,
    setPreviewRefreshing: workspaceState.setPreviewRefreshing,
    previewDevice: workspaceState.previewDevice,
    setPreviewDevice: workspaceState.setPreviewDevice,
    previewRefreshTimerRef: workspaceState.previewRefreshTimerRef,
    clearPreviewRefreshTimer: workspaceState.clearPreviewRefreshTimer,
    finishPreviewRefresh: workspaceState.finishPreviewRefresh,
    appName: workspaceState.appName,
    publishState: workspaceState.publishState,
    unpublishing: workspaceState.unpublishing,
    sourceOnlyPreview: previewState.sourceOnlyPreview,
    setSourceOnlyPreview: previewState.setSourceOnlyPreview,
    iframeUrl: previewState.iframeUrl,
    setPreviewReady: previewState.setPreviewReady,
    previewReadyRef: previewState.previewReadyRef,
    setDisplayedPreviewUrl: previewState.setDisplayedPreviewUrl,
    displayedPreviewUrlRef: previewState.displayedPreviewUrlRef,
    previewPauseReason: previewState.previewPauseReason,
    sessionLoadFailure: previewState.sessionLoadFailure,
    retrySessionLoad: previewState.retrySessionLoad,
    isRestoring: previewState.isRestoring,
    setIsRestoring: previewState.setIsRestoring,
    runtimeSid: previewState.runtimeSid,
    runtimeSidRef: previewState.runtimeSidRef,
    iframeUrlRef: previewState.iframeUrlRef,
    previewIframeRef: previewState.previewIframeRef,
    clearPreviewRevealTimer: previewState.clearPreviewRevealTimer,
    hasPreviewUrl: previewState.hasPreviewUrl,
    hasDisplayedPreview: previewState.hasDisplayedPreview,
    previewView: previewState.previewView,
    awaitingInput: previewState.awaitingInput,
    pendingQuestion: previewState.pendingQuestion,
    previewProblem: previewState.previewProblem,
    previewInteractionBlocked: previewState.previewInteractionBlocked,
    showPreviewContinuityOverlay: previewState.showPreviewContinuityOverlay,
    lastPreviewBootPhase: previewState.lastPreviewBootPhase,
    previewEmptyCopy: previewState.previewEmptyCopy,
    pendingDecisions: turnState.pendingDecisions,
    turnCancellationPending: turnState.turnCancellationPending,
    logLines: turnState.logLines,
    previewFiles: turnState.previewFiles,
    codeFiles: turnState.codeFiles,
    codeSelected: turnState.codeSelected,
    setCodeSelected: turnState.setCodeSelected,
    codeContent: turnState.codeContent,
    fileSheetOpen: turnState.fileSheetOpen,
    setFileSheetOpen: turnState.setFileSheetOpen,
    postInFlight: turnState.postInFlight,
    composerBusy: turnState.composerBusy,
    conversationScrollRef: turnState.conversationScrollRef,
    conversationContentRef: turnState.conversationContentRef,
    followConversationTailRef: turnState.followConversationTailRef,
    previousConversationScrollTopRef: turnState.previousConversationScrollTopRef,
    programmaticConversationScrollRef: turnState.programmaticConversationScrollRef,
    displayHistory: turnState.displayHistory,
    showConversationSkeleton: turnState.showConversationSkeleton,
    reopenSandbox: reopenSandbox.reopenSandbox,
    checkPreviewRuntime: previewHealth.checkPreviewRuntime,
    slowRestore: previewHealth.slowRestore,
    stopPreviewWait: previewHealth.stopPreviewWait,
    send: sendPrompt.send,
    editUserMessage: sendPrompt.editUserMessage,
    retry: sendPrompt.retry,
    retryPreviewRecovery: previewRetry.retryPreviewRecovery,
    onSubmitAnswers: decisionAnswers.onSubmitAnswers,
    planLoading: decisionAnswers.planLoading,
    onSubmitDecision: decisionAnswers.onSubmitDecision,
    publishAgent: publishActions.publishAgent,
    cancelDeploy: publishActions.cancelDeploy,
    unpublishAgent: publishActions.unpublishAgent,
    stopBuildTurn: cancelTurn.stopBuildTurn,
  };
}
export type StudioController = ReturnType<typeof useStudioController>;
