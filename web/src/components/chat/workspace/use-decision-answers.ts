import { useCallback, useRef, useState } from "react";
import { type DecisionResponse } from "@atoms-demo/decision-ui";
import { recordAcceptedStudioAnswer, isPlanWaiting } from "@/lib/studioAnswer";
import { rememberAnswer } from "./interaction-recovery";
import { apiFetch } from "@/lib/apiUrl";
import { buildAnswerPayload } from "@/lib/decision-answer-payload";
import type { useSessionState } from "./use-session-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";

export function useDecisionAnswers(state: ReturnType<typeof useSessionState> & ReturnType<typeof usePreviewState> & ReturnType<typeof useTurnState>) {
  const {
    sidRef,
    dispatchLifecycle,
    lifecycleRef,
    raiseLocalProblem,
    clearStudioProblems,
    setHistory,
    runtimeSid,
    setRuntimeState,
    pendingRequestRef,
    pendingDecisions,
    setPendingDecisions,
    decisionRequestIdsRef,
  } = state;
  const inFlight = useRef(new Set<string>());
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const planLoading = isPlanWaiting(state.pendingQuestion?.requestId, submittingId, state.loading);
  const onSubmitAnswers = useCallback(
    async (agentKey: string, answers: Record<string, string>, planRequestId?: string) => {
      const appRef = sidRef.current || runtimeSid;
      const requestId = pendingRequestRef.current;
      if (!appRef || !requestId || inFlight.current.has(requestId)) return;
      if (answers.__plan_action && planRequestId !== requestId) return;
      const turnId = state.activeTurnIdRef.current;
      if (!turnId && !state.loadingRef.current) {
        raiseLocalProblem({
          code: "DISCUSSION_INTERRUPTED", owner: "transport", surface: "composer",
          title: "Planning was interrupted", message: "This request is no longer active. Retry to continue.", action: "retry-turn",
        });
        return;
      }
      inFlight.current.add(requestId);
      setSubmittingId(requestId);
      try {
        clearStudioProblems("composer", "decision");
        const response = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/respond`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestId, answers, approved: true }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const receipt = await response.json();
        if (receipt?.ok !== true) throw new Error("The pending request was not accepted.");
        if (turnId !== state.activeTurnIdRef.current || state.lastBuildTerminalRef.current) return;
        rememberAnswer(appRef, requestId, answers);
        // The next plan can arrive over SSE before the previous POST resolves.
        if (pendingRequestRef.current === requestId) {
          pendingRequestRef.current = null;
          setRuntimeState((prev) => (prev.pendingQuestion?.requestId === requestId ? { ...prev, pendingQuestion: null } : prev));
          state.setLoading(true);
          dispatchLifecycle({ type: "attempt-execution", execution: "running", turnId: lifecycleRef.current.attempt.turnId });
        }
        // A queued response does not prove approval. The confirmed plan event owns that state.
        if (!answers.__plan_action) setHistory((prev) => recordAcceptedStudioAnswer(prev, agentKey, requestId, answers));
      } catch (cause) {
        if (pendingRequestRef.current !== requestId || turnId !== state.activeTurnIdRef.current || state.lastBuildTerminalRef.current) return;
        // Leave the live stream and the unanswered card intact for a retry.
        state.setLoading(false);
        state.setIsResumingLiveRun(false);
        dispatchLifecycle({ type: "attempt-execution", execution: "idle", turnId: turnId ?? undefined });
        raiseLocalProblem({
          code: "DECISION_SUBMIT_FAILED",
          owner: "decision",
          surface: "composer",
          title: "Answer not confirmed",
          message: "We could not confirm your answer. Your choices are still here. Try again.",
          action: "none",
          technicalDetails: cause instanceof Error ? cause.message : undefined,
        });
      } finally {
        inFlight.current.delete(requestId);
        setSubmittingId((current) => (current === requestId ? null : current));
      }
    },
    [clearStudioProblems, raiseLocalProblem, runtimeSid]
  );

  const onSubmitDecision = useCallback(
    async (id: string, value: DecisionResponse) => {
      const decision = pendingDecisions.find((d) => d.id === id) ?? null;
      const requestId = decisionRequestIdsRef.current.get(id);
      const sid = sidRef.current || runtimeSid;
      if (!sid) return;
      try {
        clearStudioProblems("composer", "decision");
        const response = await apiFetch(`/api/session/${encodeURIComponent(sid)}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildAnswerPayload(decision, id, value, requestId)),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setPendingDecisions((prev) => prev.filter((candidate) => candidate.id !== id));
        decisionRequestIdsRef.current.delete(id);
        dispatchLifecycle({ type: "attempt-execution", execution: "running", turnId: lifecycleRef.current.attempt.turnId });
      } catch (cause) {
        raiseLocalProblem({
          code: "DECISION_SUBMIT_FAILED",
          owner: "decision",
          surface: "composer",
          title: "Choice was not sent",
          message: "The choice was not sent. Try again.",
          action: "none",
          technicalDetails: cause instanceof Error ? cause.message : undefined,
        });
      }
    },
    [clearStudioProblems, pendingDecisions, raiseLocalProblem, runtimeSid]
  );

  return { onSubmitAnswers, onSubmitDecision, planLoading };
}
