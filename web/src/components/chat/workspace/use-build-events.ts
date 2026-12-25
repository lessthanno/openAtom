import { useRef, useEffect, useCallback } from "react";
import type { WebBuildEvent } from "@atoms-demo/harness";
import { isStudioEventFromDifferentActiveTurn } from "@/lib/studioTurnProjection";
import { applyHistoricalStudioBuildEvent } from "@/lib/applyHistoricalStudioBuildEvent";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import { type ApplyWebBuildEventOptions, normalizePreviewFilePath, ANSI_ESCAPE_RE } from "./studio-runtime";
import { sanitizeAgentSpeakChunk } from "./session-history";
import { stringValue } from "./session-data";
import { applyPreviewEvent } from "./apply-preview-event";
import { applyToolEvent } from "./apply-tool-event";
import { applyAgentEvent } from "./apply-agent-event";
import { applyPlanEvent } from "./apply-plan-event";
import { applyTerminalEvent } from "./apply-terminal-event";

export type BuildEventState = ReturnType<typeof useSessionState> &
  ReturnType<typeof useWorkspaceState> &
  ReturnType<typeof usePreviewState> &
  ReturnType<typeof useTurnState>;

export function useBuildEvents(state: BuildEventState) {
  const {
    raiseStudioProblem,
    raiseLocalProblem,
    setHistory,
    historyRef,
    activeTurnIdRef,
    activeTurnStartedAtRef,
    setActiveTurnStartedAt,
    getSavedSnapshotRestoreRef,
    isRestoring,
    preserveLoadedPreviewDuringRestart,
    setPreviewUrlPendingLoad,
    keepWorkspaceTabsReady,
    ensureBuiltAgentForUrl,
    setTurnCancellationPendingState,
    setLogLines,
    activityEventSeqRef,
    pendingCompletionSummariesRef,
    persistCurrentSessionImmediately,
    clearPreviewStatusPoll,
    settleInterruptedPreview,
    upsertPreviewFile,
    patchAgentMsg,
    upsertToolCall,
    isAbandonedCancelledTurn,
  } = state;
  const applyWebBuildEvent = useCallback(
    (j: WebBuildEvent, options: ApplyWebBuildEventOptions) => {
      const isReplay = options.isReplay === true;
      const eventTurnId = typeof j.turnId === "string" && j.turnId ? j.turnId : undefined;
      const eventType = typeof j.type === "string" ? j.type : undefined;
      const activeTurnIdBeforeEvent = activeTurnIdRef.current;
      // With no current owner, late frames of a sealed turn still belong
      // to history. They cannot reclaim Preview or terminate a later run.
      const sealed = !activeTurnIdBeforeEvent && eventTurnId && historyRef.current.some(
        (message) => message.role === "assistant" && message.turnId === eventTurnId &&
          (message.turnStatus === "failed" || message.turnStatus === "completed" || message.turnStatus === "cancelled")
      );
      if (
        sealed || isStudioEventFromDifferentActiveTurn({
          activeTurnId: activeTurnIdBeforeEvent,
          ...(eventTurnId ? { eventTurnId } : {}),
          ...(eventType ? { eventType } : {}),
          isReplay,
        })
      ) {
        applyHistoricalStudioBuildEvent(j, { isReplay, eventId: options.eventId }, eventTurnId, eventType, {
          patchAgentMsg,
          upsertToolCall,
          setHistory,
          historyRef,
          pendingCompletionSummariesRef,
          activityEventSeqRef,
          sanitizeAgentSpeakChunk,
          normalizePreviewFilePath,
          stringValue,
        });
        return;
      }
      if (isAbandonedCancelledTurn(eventTurnId)) {
        return;
      }
      if (eventTurnId && !activeTurnIdBeforeEvent) activeTurnIdRef.current = eventTurnId;
      const eventTurnStartedAt = typeof j.turnStartedAt === "number" && Number.isFinite(j.turnStartedAt) && j.turnStartedAt > 0 ? j.turnStartedAt : undefined;
      if (eventTurnStartedAt !== undefined) {
        activeTurnStartedAtRef.current = eventTurnStartedAt;
        setActiveTurnStartedAt(eventTurnStartedAt);
      }
      if (applyPreviewEvent(state, j, options)) return;
      applyToolEvent(state, j, options, eventTurnId, isReplay);
      applyAgentEvent(state, j, options, eventTurnId, eventTurnStartedAt, isReplay);
      if (applyPlanEvent(state, j, eventTurnId, isReplay)) return;
      if (applyTerminalEvent(state, j, eventTurnId, activeTurnIdBeforeEvent)) return;
      if (j.harnessLog) {
        const clean = j.harnessLog.replace(ANSI_ESCAPE_RE, "");
        setLogLines((prev) => [...prev, clean].slice(-400));
      }
      if (j.harnessWarn) {
        const clean = "⚠ " + j.harnessWarn.replace(ANSI_ESCAPE_RE, "");
        setLogLines((prev) => [...prev, clean].slice(-400));
      }
    },
    [
      clearPreviewStatusPoll,
      ensureBuiltAgentForUrl,
      getSavedSnapshotRestoreRef,
      isRestoring,
      keepWorkspaceTabsReady,
      patchAgentMsg,
      persistCurrentSessionImmediately,
      preserveLoadedPreviewDuringRestart,
      raiseLocalProblem,
      raiseStudioProblem,
      settleInterruptedPreview,
      setPreviewUrlPendingLoad,
      setTurnCancellationPendingState,
      upsertPreviewFile,
      upsertToolCall,
    ]
  );
  const applyWebBuildEventRef = useRef(applyWebBuildEvent);
  useEffect(() => {
    applyWebBuildEventRef.current = applyWebBuildEvent;
  }, [applyWebBuildEvent]);
  return { applyWebBuildEventRef };
}
