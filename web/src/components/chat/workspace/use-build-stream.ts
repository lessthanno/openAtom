import { useEffect } from "react";
import type { WebBuildEvent } from "@atoms-demo/harness";
import { clearStudioReconnectPhase } from "@/lib/studioLivePhase";
import { isSupersededReplayTerminal, shouldResetStudioStreamReconnect } from "@/lib/studioStreamReplay";
import { openAuthenticatedEventStream, shouldVerifyPreviewAfterStreamEnd } from "@/lib/studioEventStream";
import { shouldHandleStudioEventAsTransportError } from "@/lib/studioTurnProjection";
import { studioProblemFromApiFailure } from "@/lib/studioLifecycle";
import { prepareStudioActiveTurnHistory } from "@/lib/studioRecovery";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useBuildEvents } from "./use-build-events";
import type { useReopenSandbox } from "./use-reopen-sandbox";
import { type RuntimeStreamState, type RuntimeTerminalEvent, type RuntimeStreamOpenedEvent } from "./studio-runtime";
import { toErrorString } from "./studio-errors";
import { flushSessionRemote } from "./session-persistence";
import { createTerminalHandler } from "./recover-stream";

export function useBuildStream(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useBuildEvents> &
    ReturnType<typeof useReopenSandbox>
) {
  const {
    sid,
    lastBuildTerminalRef,
    setLoading,
    loadingRef,
    dispatchLifecycle,
    lifecycleRef,
    raiseLocalProblem,
    setHistory,
    historyRef,
    activeTurnIdRef,
    activeTurnStartedAtRef,
    setActiveTurnStartedAt,
    getSavedSnapshotRestoreRef,
    setPhase,
    appendProblemMessage,
    showProblemMessage,
    streamRestartKey,
    setStreamRestartKey,
    setIsRestoring,
    setIsResumingLiveRun,
    runtimeSid,
    setRuntimeState,
    runtimeStateRef,
    iframeUrlRef,
    lastEventIdRef,
    streamStateRef,
    followBuildStream,
    setFollowBuildStream,
    turnCancellationPendingRef,
    cancellationTurnIdRef,
    setTurnCancellationPendingState,
    streamReconnectTimerRef,
    streamReconnectAttemptsRef,
    MAX_STREAM_RECONNECT_ATTEMPTS,
    postInFlight,
    clearStreamReconnectTimer,
    schedulePreviewStatusPoll,
    setSystemNotice,
    showSnapshotRestoreUnavailable,
    isAbandonedCancelledTurn,
    applyWebBuildEventRef,
    reopenSandbox,
  } = state;

  /* Preview lifecycle is owned by `reopenSandbox()` + `/status`, independently
     from task SSE. Bootstrap may restore a persisted Preview, but that operation
     must never create a turn or change Completed chat history. */

  /* Do not close the sandbox from React unmount or hidden-tab cleanup.
     WebStudio can remount during route/tab state changes after a build
     completes, and killing E2B there leaves the iframe pointed at a deleted
     sandbox. Runtime expiry and explicit server-side lifecycle controls own
     release; visibility changes only flush durable client state. */

  /* Refresh resume — if we load into a page that already has a runtimeSid,
     open a long SSE to /stream starting after the last event we saw. Server
     replays any missed events and then keeps streaming live. Only runs when
     NOT currently loading (we don't want to dupe POST SSE + /stream events
     during an in-flight POST send). */
  useEffect(() => {
    if (!runtimeSid || postInFlight || !followBuildStream) return;
    const appRef = sid || runtimeSid;
    clearStreamReconnectTimer();
    streamStateRef.current = "connecting";
    const persistedLast = runtimeStateRef.current.lastEventId ?? 0;
    const storedLast = Math.max(lastEventIdRef.current, Number.isFinite(persistedLast) ? persistedLast : 0);
    lastEventIdRef.current = storedLast;
    const replayPreviewUrlRef = { current: null as string | null };
    const es = openAuthenticatedEventStream(`/api/app/${encodeURIComponent(appRef)}/stream?from=${storedLast}`);
    let streamEnded = false;
    let inactiveTimer: number | undefined;
    let replayThroughId: number | null = null;
    const stopStream = (nextState: RuntimeStreamState) => {
      streamEnded = true;
      window.clearTimeout(inactiveTimer);
      streamStateRef.current = nextState;
      clearStreamReconnectTimer();
      es.close();
    };
    const restoreFromTerminal = createTerminalHandler(state, stopStream);
    es.onmessage = (msg) => {
      if (!msg.data) return;
      if (msg.data === "[DONE]") {
        // [DONE] closes one transport response; it is not a task terminal.
        // `turn_completed` alone owns Agent outcome, duration, and history.
        streamReconnectAttemptsRef.current = 0;
        setFollowBuildStream(false);
        stopStream("stopped");
        setIsResumingLiveRun(false);
        // Closing SSE is not a runtime transition. In particular a failed or
        // cancelled turn must not restart Preview or overwrite its diagnostic.
        if (!lastBuildTerminalRef.current) state.releaseDisconnectedTurn();
        else if (shouldVerifyPreviewAfterStreamEnd(lastBuildTerminalRef.current)) schedulePreviewStatusPoll(500);
        // Stream ended — force-flush any pending session save (so the last
        // bubble is persisted immediately, not 10s later) and invalidate
        // the Recent list so the sidebar picks up the new updatedAt.
        void flushSessionRemote();
        return;
      }
      try {
        const j = JSON.parse(msg.data) as WebBuildEvent;
        streamStateRef.current = "active";
        let eventId: number | null = null;
        if (msg.lastEventId) {
          const id = Number(msg.lastEventId);
          eventId = Number.isNaN(id) ? null : id;
        }
        const streamOpened = j as unknown as RuntimeStreamOpenedEvent;
        if (streamOpened.type === "stream_opened") {
          const currentSeq = Number(streamOpened.currentSeq);
          replayThroughId = Number.isFinite(currentSeq) ? currentSeq : storedLast;
          const openedTurnId = typeof streamOpened.activeTurnId === "string" ? streamOpened.activeTurnId : null;
          if (isAbandonedCancelledTurn(openedTurnId) || lifecycleRef.current.attempt.request === "posting") {
            setFollowBuildStream(false);
            setLoading(false);
            setIsResumingLiveRun(false);
            return;
          }
          // The stream may stay open on heartbeats after a worker restart.
          // Allow an idle handshake to replay the terminal before detaching.
          if ((streamOpened as { active?: boolean }).active === false) {
            inactiveTimer = window.setTimeout(() => {
              if (streamEnded || lastBuildTerminalRef.current) return;
              stopStream("stopped");
              state.releaseDisconnectedTurn();
            }, 15_000);
          }
          activeTurnIdRef.current = openedTurnId;
          if (activeTurnIdRef.current) {
            const activeHistory = prepareStudioActiveTurnHistory(historyRef.current, activeTurnIdRef.current);
            if (activeHistory.length !== historyRef.current.length) {
              historyRef.current = activeHistory;
              setHistory(activeHistory);
            }
          }
          const openedStartedAt = Number(streamOpened.activeTurnStartedAt);
          if (Number.isFinite(openedStartedAt) && openedStartedAt > 0) {
            activeTurnStartedAtRef.current = openedStartedAt;
            setActiveTurnStartedAt(openedStartedAt);
          }
          dispatchLifecycle({ type: "stream-live", lastEventId: Number.isFinite(currentSeq) ? currentSeq : undefined });
          return;
        }
        const isReplay = eventId !== null && replayThroughId !== null && eventId <= replayThroughId;
        const terminal = j as RuntimeTerminalEvent;
        if (terminal.terminal === true) {
          if (
            isSupersededReplayTerminal({
              terminal: true,
              isReplay,
              eventId,
              replayThroughId,
            })
          ) {
            return;
          }
          restoreFromTerminal(terminal);
          return;
        }
        // Server emits this synthetic frame when client connects mid-turn.
        // Lock the Composer so user can't double-send while build is active.
        if ((j as { type?: string }).type === "turn_active") {
          window.clearTimeout(inactiveTimer);
          const eventActiveTurnId = typeof j.turnId === "string" && j.turnId.trim() ? j.turnId.trim() : null;
          const cancelledSameTurn =
            Boolean(eventActiveTurnId) &&
            historyRef.current.some((message) => message.role === "assistant" && message.turnId === eventActiveTurnId && message.turnStatus === "cancelled");
          if (cancelledSameTurn || lifecycleRef.current.attempt.execution === "cancelled" || lifecycleRef.current.attempt.request === "posting") {
            setFollowBuildStream(false);
            setLoading(false);
            setIsResumingLiveRun(false);
            return;
          }
          const cancellationMatchesActiveTurn =
            turnCancellationPendingRef.current && (!eventActiveTurnId || !cancellationTurnIdRef.current || cancellationTurnIdRef.current === eventActiveTurnId);
          if (cancellationMatchesActiveTurn) {
            setFollowBuildStream(false);
            setLoading(false);
            setIsResumingLiveRun(false);
            schedulePreviewStatusPoll(500);
            return;
          }
          if (turnCancellationPendingRef.current) {
            setTurnCancellationPendingState(false);
            cancellationTurnIdRef.current = null;
          }
          activeTurnIdRef.current = eventActiveTurnId ?? activeTurnIdRef.current;
          dispatchLifecycle({ type: "runtime-turn-synced", activeTurnId: activeTurnIdRef.current, cancellingTurnId: null });
          dispatchLifecycle({ type: "stream-live", lastEventId: eventId ?? undefined });
          if (activeTurnIdRef.current) {
            const activeHistory = prepareStudioActiveTurnHistory(historyRef.current, activeTurnIdRef.current);
            if (activeHistory.length !== historyRef.current.length) {
              historyRef.current = activeHistory;
              setHistory(activeHistory);
            }
          }
          if (typeof j.turnStartedAt === "number" && Number.isFinite(j.turnStartedAt)) {
            activeTurnStartedAtRef.current = j.turnStartedAt;
            setActiveTurnStartedAt(j.turnStartedAt);
          }
          setLoading(true);
          setIsResumingLiveRun(true);
          return;
        }
        setIsResumingLiveRun(false);
        // Track latest event id for next refresh-resume.
        if (eventId !== null) {
          if (eventId > lastEventIdRef.current) {
            lastEventIdRef.current = eventId;
            setRuntimeState((prev) => (prev.lastEventId === eventId ? prev : { ...prev, lastEventId: eventId }));
          }
        }
        if (shouldHandleStudioEventAsTransportError(j)) {
          setIsResumingLiveRun(false);
          setLoading(false);
          setIsRestoring(false);
          setPhase("");
          setSystemNotice("");
          const errText = typeof j.message === "string" && j.message.trim() ? j.message.trim() : toErrorString(j.error);
          if (/session not found/i.test(errText)) {
            restoreFromTerminal({
              ...j,
              terminal: true,
              code: "SESSION_EXPIRED",
              restorable: true,
              message: errText,
            });
            return;
          }
          state.releaseDisconnectedTurn();
          if (j.error === "QUOTA_INSUFFICIENT") {
            const message = typeof j.message === "string" ? j.message : "Model quota is exhausted. Generation is paused.";
            showProblemMessage(message, "QUOTA_INSUFFICIENT");
          } else if (j.error === "MODEL_PROVIDER_UNAVAILABLE") {
            const message = typeof j.message === "string" ? j.message : "The model service is unavailable. Try again.";
            appendProblemMessage(
              studioProblemFromApiFailure({
                code: "MODEL_PROVIDER_UNAVAILABLE",
                message,
                attemptId: lifecycleRef.current.attempt.attemptId,
                turnId: activeTurnIdRef.current ?? undefined,
              })
            );
          } else {
            showProblemMessage(errText, typeof j.error === "string" ? j.error : undefined);
          }
          return;
        }
        if (shouldResetStudioStreamReconnect({ eventType: (j as { type?: unknown }).type, isReplay })) {
          streamReconnectAttemptsRef.current = 0;
          setPhase(clearStudioReconnectPhase);
          setSystemNotice(clearStudioReconnectPhase);
        }
        applyWebBuildEventRef.current(j, { previewUrlRef: replayPreviewUrlRef, isReplay, eventId });
      } catch {
        /* ignore malformed */
      }
    };
    es.onerror = () => {
      es.close();
      window.clearTimeout(inactiveTimer);
      dispatchLifecycle({ type: "stream-reconnecting" });
      if (turnCancellationPendingRef.current) {
        stopStream("stopped");
        setFollowBuildStream(false);
        setLoading(false);
        setIsResumingLiveRun(false);
        schedulePreviewStatusPoll(500);
        return;
      }
      if (streamEnded || streamStateRef.current === "terminal" || streamStateRef.current === "stopped") {
        return;
      }
      streamReconnectAttemptsRef.current += 1;
      if (streamReconnectAttemptsRef.current >= MAX_STREAM_RECONNECT_ATTEMPTS) {
        stopStream("stopped");
        setFollowBuildStream(false);
        setIsResumingLiveRun(false);
        setIsRestoring(false);
        setPhase("");
        setSystemNotice("");
        streamReconnectAttemptsRef.current = 0;
        state.releaseDisconnectedTurn();
        return;
      }
      streamStateRef.current = "connecting";
      if (loadingRef.current) {
        setIsResumingLiveRun(true);
        const reconnectingText = "Build connection interrupted. Reconnecting…";
        setPhase(reconnectingText);
        setSystemNotice(reconnectingText);
      }
      // Reopen EventSource with current lastEventId to avoid replaying stale events.
      clearStreamReconnectTimer();
      streamReconnectTimerRef.current = window.setTimeout(() => {
        streamReconnectTimerRef.current = null;
        if (streamStateRef.current === "terminal" || streamStateRef.current === "stopped") {
          return;
        }
        setStreamRestartKey((k) => k + 1);
      }, 2000);
    };
    return () => {
      window.clearTimeout(inactiveTimer);
      clearStreamReconnectTimer();
      es.close();
    };
  }, [
    sid,
    runtimeSid,
    postInFlight,
    followBuildStream,
    streamRestartKey,
    reopenSandbox,
    clearStreamReconnectTimer,
    getSavedSnapshotRestoreRef,
    raiseLocalProblem,
    schedulePreviewStatusPoll,
    appendProblemMessage,
    showProblemMessage,
    showSnapshotRestoreUnavailable,
    setTurnCancellationPendingState,
  ]);
}
