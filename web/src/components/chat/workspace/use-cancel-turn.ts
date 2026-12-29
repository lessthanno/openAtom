import { settlePendingInteraction } from "./interaction-recovery";
import { apiFetch } from "@/lib/apiUrl";
import { resolveStudioUiLanguage } from "@/lib/studioActivityTimeline";
import { projectStudioTerminalHistory, projectStudioTurnCompletion } from "@/lib/studioTurnProjection";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import { type ChatMsg } from "./session-data";
import { studioOverlapCancelRefs } from "./studio-runtime";

export function useCancelTurn(
  state: ReturnType<typeof useSessionState> & ReturnType<typeof useWorkspaceState> & ReturnType<typeof usePreviewState> & ReturnType<typeof useTurnState>
) {
  const {
    sidRef,
    lastBuildTerminalRef,
    setLoading,
    dispatchLifecycle,
    lifecycleRef,
    raiseLocalProblem,
    clearStudioProblems,
    setHistory,
    historyRef,
    activeTurnIdRef,
    activeTurnStartedAtRef,
    setActiveTurnStartedAt,
    setPhase,
    setStreamRestartKey,
    previewStatusSeqRef,
    setIsResumingLiveRun,
    runtimeSidRef,
    setFollowBuildStream,
    turnCancellationPendingRef,
    cancellationTurnIdRef,
    setTurnCancellationPendingState,
    persistCurrentSessionImmediately,
    clearStreamReconnectTimer,
    clearPreviewStatusPoll,
    setSystemNotice,
    settleInterruptedPreview,
    rememberCancelledTurnId,
  } = state;

  function settleCancelledTurn(turnId: string | null) {
    let lastOpenAssistant: ChatMsg | undefined;
    for (let index = historyRef.current.length - 1; index >= 0; index -= 1) {
      const message = historyRef.current[index];
      if (!message) continue;
      if (message.role === "user") break;
      if (message.role === "assistant" && !message.turnStatus) {
        lastOpenAssistant = message;
        break;
      }
    }
    const lastMessage = historyRef.current[historyRef.current.length - 1];
    const alreadySealedCancelled = lastMessage?.role === "assistant" && lastMessage.turnStatus === "cancelled" && !lastOpenAssistant;
    const settledTurnId =
      lastOpenAssistant?.turnId || turnId?.trim() || lifecycleRef.current.attempt.turnId || `cancelled:${lifecycleRef.current.attempt.attemptId ?? "local"}`;
    rememberCancelledTurnId(settledTurnId);
    lastBuildTerminalRef.current = "cancelled";
    settlePendingInteraction(state);
    settleInterruptedPreview();
    rememberCancelledTurnId(turnId);
    rememberCancelledTurnId(lifecycleRef.current.attempt.turnId);
    const latestUserContent = [...historyRef.current].reverse().find((message) => message.role === "user")?.content;
    const responseLanguage = resolveStudioUiLanguage(typeof latestUserContent === "string" ? latestUserContent : "", historyRef.current);
    setTurnCancellationPendingState(false);
    cancellationTurnIdRef.current = null;
    setFollowBuildStream(false);
    setStreamRestartKey((key) => key + 1);
    setLoading(false);
    setIsResumingLiveRun(false);
    setPhase("");
    setSystemNotice("");
    activeTurnIdRef.current = null;
    activeTurnStartedAtRef.current = null;
    setActiveTurnStartedAt(null);
    dispatchLifecycle({ type: "turn-terminal", turnId: settledTurnId, status: "cancelled" });
    const nextHistory = lastOpenAssistant
      ? historyRef.current.map((message) =>
          message === lastOpenAssistant ? projectStudioTurnCompletion(message, { status: "cancelled", language: responseLanguage }) : message
        )
      : lastMessage?.role === "user"
        ? [
            ...historyRef.current,
            projectStudioTurnCompletion(
              { role: "assistant", content: "", ...(settledTurnId ? { turnId: settledTurnId } : {}) },
              { status: "cancelled", language: responseLanguage }
            ),
          ]
        : alreadySealedCancelled
          ? historyRef.current
          : projectStudioTerminalHistory(historyRef.current, {
              turnId: settledTurnId,
              missingOwner: "insert-after-user",
              completion: { status: "cancelled", language: responseLanguage },
            });
    historyRef.current = nextHistory;
    setHistory(nextHistory);
    void persistCurrentSessionImmediately(nextHistory);
  }

  async function stopBuildTurn() {
    if (lifecycleRef.current.attempt.execution === "cancelled") {
      setTurnCancellationPendingState(false);
      cancellationTurnIdRef.current = null;
      setFollowBuildStream(false);
      setStreamRestartKey((key) => key + 1);
      setLoading(false);
      setIsResumingLiveRun(false);
      setPhase("");
      setSystemNotice("");
      activeTurnIdRef.current = null;
      dispatchLifecycle({
        type: "turn-terminal",
        turnId: lifecycleRef.current.attempt.turnId || `cancelled:${lifecycleRef.current.attempt.attemptId ?? "local"}`,
        status: "cancelled",
      });
      return;
    }
    if (turnCancellationPendingRef.current) return;
    const currentSid = runtimeSidRef.current;
    const overlapCancelRefs = studioOverlapCancelRefs(currentSid, sidRef.current);
    const cancellationTurnId =
      activeTurnIdRef.current ??
      lifecycleRef.current.attempt.turnId ??
      [...historyRef.current].reverse().find((message) => message.role === "assistant" && !message.turnStatus)?.turnId ??
      null;
    cancellationTurnIdRef.current = cancellationTurnId;
    setTurnCancellationPendingState(true);
    clearStudioProblems("composer", "cancellation");
    previewStatusSeqRef.current += 1;
    clearPreviewStatusPoll();
    clearStreamReconnectTimer();
    settleCancelledTurn(cancellationTurnId);
    if (overlapCancelRefs.length === 0) return;
    try {
      let lastFailure: { message?: string } | null = null;
      let anyOk = false;
      for (const appRef of overlapCancelRefs) {
        const response = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/turn-cancel`, {
          method: "POST",
        });
        const result = (await response.json().catch(() => ({}))) as { cancelled?: boolean; reason?: string; message?: string; turnId?: string };
        if (response.ok) anyOk = true;
        else lastFailure = { message: result.message };
      }
      if (!anyOk) {
        raiseLocalProblem({
          code: "TURN_CANCEL_FAILED",
          owner: "cancellation",
          surface: "composer",
          title: "Stop confirmation did not arrive",
          message: lastFailure?.message || "The previous run may still be wrapping up. You can send the next request.",
          action: "none",
        });
        return;
      }
    } catch (error) {
      raiseLocalProblem({
        code: "TURN_CANCEL_NETWORK_ERROR",
        owner: "cancellation",
        surface: "composer",
        title: "Stop request interrupted",
        message: "The previous run may still be wrapping up. You can send the next request.",
        action: "none",
        technicalDetails: error instanceof Error ? error.message : undefined,
      });
    }
  }
  return { stopBuildTurn };
}
