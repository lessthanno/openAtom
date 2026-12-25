import { hasPromptBody } from "@/lib/agentMentions";
import { useLayoutEffect, useCallback } from "react";
import { apiFetch } from "@/lib/apiUrl";
import { isUntitledStudioAppName, studioAppTitleFromPrompt } from "@/lib/studioAppTitle";
import { createStudioMessageEditBranch } from "@/lib/studioMessageEditing";
import { appendAcceptedStudioUserMessage } from "@/lib/studioSendState";
import { retireStudioAttemptProblems, studioProblemFromApiFailure } from "@/lib/studioLifecycle";
import { latestStudioRetryPrompt, prepareStudioActiveTurnHistory, prepareStudioRetryHistory, settleStudioRetryHistory } from "@/lib/studioRecovery";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useConversationScroll } from "./use-conversation-scroll";
import { type SendOptions, type ChatMsg } from "./session-data";
import { genSid } from "./session-persistence";
import { studioOverlapCancelRefs } from "./studio-runtime";
import { extractApiProblem } from "./studio-errors";
import { planningRetry } from "./interaction-recovery";
import { latestUserPrompt } from "./session-history";

export function useSendPrompt(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useConversationScroll>
) {
  const {
    sid,
    sidRef,
    restoreSidRef,
    lastBuildTerminalRef,
    previewOperationSeqRef,
    verifiedPreviewRef,
    turnHadVerifiedPreviewRef,
    input,
    setInput,
    loading,
    setLoading,
    loadingRef,
    dispatchLifecycle,
    lifecycleView,
    raiseStudioProblem,
    raiseLocalProblem,
    clearStudioProblems,
    setHistory,
    historyRef,
    activeTurnIdRef,
    activeTurnStartedAtRef,
    setActiveTurnStartedAt,
    getSavedSnapshotRestoreRef,
    setPhase,
    setPreviewRuntimePhase,
    appendProblemMessage,
    setStreamRestartKey,
    setAppName,
    streamRecoverUntilRef,
    setPreviewReady,
    previewReadyRef,
    setIsRestoring,
    isRestoringRef,
    setIsResumingLiveRun,
    setSkillMd,
    engSkillBufRef,
    runtimeSid,
    setRuntimeSid,
    runtimeSidRef,
    setRuntimeState,
    iframeUrlRef,
    appNameRef,
    lastPreviewBootPhase,
    lastEventIdRef,
    pendingRequestRef,
    setPendingDecisions,
    decisionRequestIdsRef,
    setFollowBuildStream,
    setPreviewFiles,
    setPostInFlight,
    postInFlightRef,
    composerBusy,
    lastSentRef,
    setLastSent,
    sendRef,
    setSystemNotice,
    followConversationTail,
  } = state;
  const send = useCallback(
    async (text?: string, options?: SendOptions) => {
      const q = (text ?? input).trim();
      if (!hasPromptBody(q) || postInFlightRef.current || (composerBusy && !options?.allowPendingDuplicate)) return;
      const currentHistory = historyRef.current;
      const requestHistory = options?.contextHistory ?? currentHistory;
      const acceptedRetireProblemId = options?.retireProblemId;
      const attemptId = `attempt:${genSid()}`;
      let started = false;
      followConversationTail();
      const followUpTurn = Boolean(runtimeSidRef.current) || historyRef.current.some((message) => message.role === "assistant");
      const startupPhase = followUpTurn ? "Thinking…" : "Reviewing your request…";
      setPreviewRuntimePhase(undefined);
      setSystemNotice(startupPhase);
      const submittedAt = Date.now();
      activeTurnStartedAtRef.current = submittedAt;
      setActiveTurnStartedAt(submittedAt);
      dispatchLifecycle({ type: "attempt-posting", attemptId, ...(options?.retryOfTurnId ? { retryOfTurnId: options.retryOfTurnId } : {}) });
      // A second click can land before React commits the disabled button.
      postInFlightRef.current = true;
      setPostInFlight(true);
      setFollowBuildStream(false);
      setIsResumingLiveRun(false);
      setLoading(true);
      if (isUntitledStudioAppName(appNameRef.current)) {
        const nextTitle = studioAppTitleFromPrompt(q);
        if (!isUntitledStudioAppName(nextTitle)) {
          appNameRef.current = nextTitle;
          setAppName(nextTitle);
        }
      }
      clearStudioProblems("composer");
      setPhase(startupPhase);
      if (!options?.suppressUserMessage) {
        setHistory((previousHistory) => {
          const next = appendAcceptedStudioUserMessage(settleStudioRetryHistory(previousHistory), q);
          historyRef.current = next;
          return next;
        });
        setInput("");
      }

      const body: Record<string, unknown> = { message: q };
      if (options?.suppressUserMessage && options.contextHistory && !getSavedSnapshotRestoreRef()) {
        body.planningRetry = planningRetry(currentHistory, q);
      }
      if (sid) body.buildSessionId = sid;
      if (runtimeSid) body.sessionId = runtimeSid;
      if (isRestoringRef.current) {
        const remountRestoreRef = restoreSidRef.current || getSavedSnapshotRestoreRef();
        if (remountRestoreRef) body.restoreFromSid = remountRestoreRef;
      } else if (!runtimeSid && restoreSidRef.current) {
        body.restoreFromSid = restoreSidRef.current;
        restoreSidRef.current = null;
      }
      // Last 15 chat messages so the coder/planner remembers the multi-turn
      // discussion. Ship only the fields the backend schema accepts (role,
      // content, attachments) — strip toolCalls / agent metadata which are
      // UI-rendering concerns. `history` here is the closure value from
      // setHistory's previous render, so it does NOT include the user message
      // we just appended this turn — that's already in `body.message`.
      const rawContextHistory =
        requestHistory[requestHistory.length - 1]?.role === "user" && requestHistory[requestHistory.length - 1]?.content.trim() === q
          ? requestHistory.slice(0, -1)
          : requestHistory;
      const contextHistory = rawContextHistory.filter(
        (message) => !message.problem || message.problem.state === "resolved" || message.problem.state === "superseded"
      );
      if (contextHistory.length > 0) {
        body.history = contextHistory.slice(-15).map((m) => ({
          role: m.role,
          content: typeof m.content === "string" ? m.content : "",
        }));
      }

      try {
        const maxOverlapRetries = 5;
        let res: Response | null = null;
        for (let overlapAttempt = 0; overlapAttempt <= maxOverlapRetries; overlapAttempt += 1) {
          res = await apiFetch(`/api/app/build`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, asyncStart: true }),
            signal: AbortSignal.timeout(45_000),
          });
          if (res.ok) break;
          const d = await res.json().catch(() => ({}));
          const problem = extractApiProblem(d, "Request failed");
          if (problem.code === "BUILD_IN_PROGRESS" && !options?.suppressUserMessage && overlapAttempt < maxOverlapRetries) {
            const overlapCancelRefs = studioOverlapCancelRefs(runtimeSidRef.current, sidRef.current);
            for (const overlappingAppRef of overlapCancelRefs) {
              await apiFetch(`/api/app/${encodeURIComponent(overlappingAppRef)}/turn-cancel`, { method: "POST" }).catch(() => null);
            }
            await new Promise((resolve) => window.setTimeout(resolve, 250 * (overlapAttempt + 1)));
            continue;
          }
          dispatchLifecycle({ type: "attempt-rejected", attemptId });
          if (problem.code === "BUILD_IN_PROGRESS") {
            raiseLocalProblem({
              code: "BUILD_IN_PROGRESS",
              owner: "composer",
              surface: "composer",
              title: "The previous run is still stopping",
              message: "Your message is preserved. Send it again after the previous run stops.",
              action: "none",
            });
            return;
          }
          const studioProblem = studioProblemFromApiFailure({
            code: problem.code,
            message: problem.message,
            attemptId,
          });
          raiseStudioProblem({
            ...studioProblem,
            owner: "transport",
            surface: "composer",
            action: studioProblem.action === "none" ? "none" : "retry-turn",
          });
          return;
        }
        if (!res?.ok) return;
        const runtimeSid = res.headers.get("x-session-id")?.trim();
        const turnId = res.headers.get("x-turn-id")?.trim() || undefined;
        if (!runtimeSid) {
          dispatchLifecycle({ type: "attempt-rejected", attemptId });
          raiseLocalProblem({
            code: "RUNTIME_SESSION_ID_MISSING",
            owner: "transport",
            surface: "composer",
            title: "Request was not accepted",
            message: "The build service did not return a session. Try again.",
            action: "retry-turn",
          });
          return;
        }
        // The build owns Preview only after the backend accepts the turn.
        // A rejected POST must leave an in-flight restore and its Retry action
        // intact. Accepted ownership settles the local restore synchronously.
        previewOperationSeqRef.current += 1;
        isRestoringRef.current = false;
        setIsRestoring(false);
        clearStudioProblems("preview");
        started = true;
        lastBuildTerminalRef.current = null;
        pendingRequestRef.current = null;
        setRuntimeState((prev) => prev.pendingQuestion ? { ...prev, pendingQuestion: null } : prev);
        lastPreviewBootPhase.current = undefined;
        if (turnId) {
          turnHadVerifiedPreviewRef.current.set(turnId, verifiedPreviewRef.current);
          activeTurnIdRef.current = turnId;
          activeTurnStartedAtRef.current = submittedAt;
        }
        dispatchLifecycle({ type: "attempt-accepted", attemptId, ...(turnId ? { turnId } : {}) });
        lastSentRef.current = q;
        setLastSent(q);
        setInput("");
        setPreviewFiles([]);
        engSkillBufRef.current = "";
        setSkillMd(null);
        const keepExistingPreview = previewReadyRef.current && /^https?:\/\//.test(iframeUrlRef.current) && !isRestoringRef.current;
        previewReadyRef.current = keepExistingPreview;
        setPreviewReady(keepExistingPreview);
        if (acceptedRetireProblemId) dispatchLifecycle({ type: "problem-superseded", problemId: acceptedRetireProblemId });
        setHistory((prev) => {
          let next = prev;
          if (options?.retryOfTurnId) {
            next = retireStudioAttemptProblems(next, { turnId: options.retryOfTurnId, reason: "retry-accepted" });
          }
          if (acceptedRetireProblemId) {
            next = next.map((message) =>
              message.problem?.id === acceptedRetireProblemId
                ? { ...message, problem: { ...message.problem, state: "superseded", action: "none" } as NonNullable<ChatMsg["problem"]> }
                : message
            );
          }
          if (!options?.suppressUserMessage) next = appendAcceptedStudioUserMessage(settleStudioRetryHistory(next), q, turnId);
          if (turnId) next = prepareStudioActiveTurnHistory(next, turnId, submittedAt);
          historyRef.current = next;
          return next;
        });
        streamRecoverUntilRef.current = 0;
        if (runtimeSid !== runtimeSidRef.current) {
          lastEventIdRef.current = 0;
          setRuntimeState((prev) => (prev.lastEventId === 0 ? prev : { ...prev, lastEventId: 0 }));
        }
        runtimeSidRef.current = runtimeSid;
        setRuntimeSid(runtimeSid);
        setFollowBuildStream(true);
        // A retry can be accepted for the same runtime session after a refresh.
        // In that case `runtimeSid` does not change, and React may batch
        // postInFlight true -> false into a no-op render. Force the /stream
        // effect to reopen so the accepted turn actually starts streaming.
        setStreamRestartKey((key) => key + 1);
      } catch (cause) {
        dispatchLifecycle({ type: "attempt-rejected", attemptId });
        raiseLocalProblem({
          code: "BUILD_REQUEST_NETWORK_ERROR",
          owner: "transport",
          surface: "composer",
          title: "Connection interrupted",
          message: "The request was not delivered. Your message and earlier activity are preserved. Try again.",
          action: "retry-turn",
          technicalDetails: cause instanceof Error ? cause.message : undefined,
        });
      } finally {
        postInFlightRef.current = false;
        setPostInFlight(false);
        if (!started) {
          setFollowBuildStream(false);
          setLoading(false);
          setIsResumingLiveRun(false);
          setPhase("");
          setSystemNotice("");
        }
      }
    },
    [
      appendProblemMessage,
      clearStudioProblems,
      composerBusy,
      followConversationTail,
      getSavedSnapshotRestoreRef,
      input,
      raiseLocalProblem,
      raiseStudioProblem,
      sid,
      runtimeSid,
    ]
  );

  useLayoutEffect(() => {
    sendRef.current = send;
  }, [send]);

  const editUserMessage = useCallback(
    (messageIndex: number, nextContent: string) => {
      if (loadingRef.current || postInFlightRef.current) return;
      const branch = createStudioMessageEditBranch(historyRef.current, messageIndex, nextContent);
      if (!branch) return;

      // Branch immediately before the edited turn. Updating the ref before
      // send() is important: React state is async, while the request history
      // must already exclude the superseded messages.
      historyRef.current = branch.contextHistory;
      setHistory(branch.contextHistory);
      setPendingDecisions([]);
      decisionRequestIdsRef.current.clear();
      pendingRequestRef.current = null;
      setRuntimeState((prev) => ({ ...prev, pendingQuestion: null }));
      clearStudioProblems("conversation");
      clearStudioProblems("composer");

      void send(branch.content, { allowPendingDuplicate: true });
    },
    [clearStudioProblems, send]
  );

  const retry = useCallback(() => {
    const currentHistory = historyRef.current;
    if (loading || composerBusy || loadingRef.current || postInFlightRef.current || activeTurnIdRef.current) return;
    // A rejected follow-up or interrupted questionnaire can share the page
    // with an older failed build. Never retire that build on a composer retry.
    const last = currentHistory.at(-1);
    const problem = last?.role === "assistant" ? last.problem : undefined;
    const turnId = last?.turnId || problem?.turnId;
    if (problem) {
      if ((problem.state && problem.state !== "active") || (problem.action && problem.action !== "retry-turn") ||
          (problem.surface && problem.surface !== "conversation") || problem.owner === "preview" ||
          (problem.turnId && problem.turnId !== turnId)) return;
    } else if (last?.turnStatus !== "failed" && lifecycleView.composerProblem?.action !== "retry-turn" && lifecycleView.pageProblem?.action !== "retry-turn") {
      return;
    }
    const q = latestStudioRetryPrompt(currentHistory, lastSentRef.current) || latestUserPrompt(currentHistory);
    if (!q) return;
    // Retry may need a cleaned request context, but the visible conversation is
    // durable product state. Do not replace it before the POST is accepted: a
    // failed reconnect must never erase replayed SSE history.
    const retryHistory = prepareStudioRetryHistory(currentHistory);
    void send(q, {
      suppressUserMessage: true,
      contextHistory: retryHistory,
      ...(turnId && (problem || last?.turnStatus === "failed") ? { retryOfTurnId: turnId } : {}),
      ...(problem?.id ? { retireProblemId: problem.id } : {}),
    });
  }, [composerBusy, lifecycleView.composerProblem, lifecycleView.pageProblem, loading, send]);

  return { send, editUserMessage, retry };
}
