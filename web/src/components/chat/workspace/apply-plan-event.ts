import { isUntitledStudioAppName } from "@/lib/studioAppTitle";
import type { WebBuildEvent } from "@atoms-demo/harness";
import type { Decision } from "@atoms-demo/decision-primitive";
import { type RuntimeContextWindow } from "@/lib/studioRuntimeState";
import { parseStudioProgressActivity } from "@/lib/studioActivityTimeline";
import { projectStudioTaskProgress } from "@/lib/studioTurnProjection";
import { settleStudioRetryHistory } from "@/lib/studioRecovery";
import { type BuildEventState } from "./use-build-events";
import { stablePublishedUrl } from "./publish-state";
import { flushSessionRemote } from "./session-persistence";
import { presentStudioQuestions } from "@/lib/studioSendState";
import { hasReplayThinkingContent } from "./session-history";

export function applyPlanEvent(state: BuildEventState, j: WebBuildEvent, eventTurnId: string | undefined, isReplay: boolean) {
  const {
    dispatchLifecycle,
    setHistory,
    historyRef,
    setBuiltAgent,
    builtAgentRef,
    setAppName,
    lastDeployedUrlRef,
    setRuntimeState,
    iframeUrlRef,
    appNameRef,
    markWorkspaceEstablished,
    hasRestorableSnapshotRef,
    pendingRequestRef,
    setPendingDecisions,
    decisionRequestIdsRef,
    finalMetaRef,
    patchAgentMsg,
  } = state;
  if (j.type === "plan" && j.plan && typeof j.plan === "object") {
    const plan = j.plan;
    setRuntimeState((prev) => ({
      ...prev,
      contextWindow: {
        ...(prev.contextWindow ?? {}),
        ...(typeof plan.intent === "string" ? { plannerIntent: plan.intent.trim() } : {}),
        ...(typeof plan.rationale === "string" ? { plannerRationale: plan.rationale.trim() } : {}),
        ...(Array.isArray(plan.roster)
          ? {
              roster: plan.roster
                .map((step: { personaKey?: string; mission?: string } | undefined) =>
                  typeof step?.personaKey === "string" && typeof step?.mission === "string"
                    ? {
                        personaKey: step.personaKey,
                        mission: step.mission,
                      }
                    : null
                )
                .filter((step: unknown): step is NonNullable<RuntimeContextWindow["roster"]>[number] => step !== null),
            }
          : {}),
      },
    }));
    // The roster is orchestration state, not a user artifact. Codex-style
    // Studio keeps it available for backend continuation/recovery without
    // rendering a Team card or a synthetic plan.json file in the chat.
    if (typeof plan.summary === "string" && plan.summary.trim()) {
      const summary = plan.summary.trim();
      const status = plan.status === "approved" ? "approved" : "awaiting_approval";
      const requestId = typeof j.requestId === "string" ? j.requestId : "";
      if (status === "approved" && pendingRequestRef.current && requestId !== pendingRequestRef.current) return;
      patchAgentMsg(
        "lead",
        (message) => ({
          ...message,
          planDraft: {
            summary,
            status,
            ...(requestId ? { requestId } : {}),
          },
        }),
        eventTurnId
      );
      if (status === "awaiting_approval" && requestId) {
        dispatchLifecycle({ type: "attempt-execution", execution: "awaiting-user", ...(eventTurnId ? { turnId: eventTurnId } : {}) });
        pendingRequestRef.current = requestId;
        setRuntimeState((prev) => ({
          ...prev,
          pendingQuestion: {
            requestId,
            agentKey: "lead",
            questions: [{ id: "__plan__", q: summary, type: "text" }],
          },
        }));
      } else if (status === "approved") {
        pendingRequestRef.current = null;
        setRuntimeState((prev) => ({ ...prev, pendingQuestion: null }));
      }
    }
  }
  if (j.type === "final" && j.result && typeof j.result === "object") {
    const nextName = typeof j.result.name === "string" && j.result.name.trim() ? j.result.name.trim() : undefined;
    const nextDescription = typeof j.result.description === "string" && j.result.description.trim() ? j.result.description.trim() : undefined;
    if (nextName && !isUntitledStudioAppName(nextName)) {
      finalMetaRef.current.name = nextName;
      appNameRef.current = nextName;
      setAppName(nextName);
    }
    if (nextDescription) {
      finalMetaRef.current.description = nextDescription;
      setBuiltAgent((prev) => (prev ? { ...prev, description: nextDescription } : prev));
    }
  }
  if (j.type === "agent_persisted" && j.agentId) {
    const agentId = j.agentId;
    const persistedEvent = j as WebBuildEvent & {
      name?: unknown;
      description?: unknown;
      result?: { name?: string; description?: string };
    };
    const candidateName = typeof persistedEvent.name === "string" && persistedEvent.name.trim() ? persistedEvent.name.trim() : persistedEvent.result?.name;
    const persistedName = isUntitledStudioAppName(candidateName) ? undefined : candidateName;
    const persistedDesc =
      typeof persistedEvent.description === "string" && persistedEvent.description.trim()
        ? persistedEvent.description.trim()
        : persistedEvent.result?.description;
    const durableUrl = stablePublishedUrl(lastDeployedUrlRef.current) || stablePublishedUrl(builtAgentRef.current?.url);
    const persistedUrl = durableUrl || iframeUrlRef.current || "";
    setBuiltAgent((prev) =>
      prev
        ? {
            ...prev,
            id: agentId,
            ...(durableUrl ? { url: durableUrl } : {}),
            ...(persistedName ? { name: persistedName } : {}),
            ...(persistedDesc ? { description: persistedDesc } : {}),
          }
        : {
            id: agentId,
            slug: "local",
            name: persistedName ?? appNameRef.current,
            description: persistedDesc ?? "Generated app",
            url: persistedUrl,
          }
    );
    setHistory((prev) => {
      const settledHistory = settleStudioRetryHistory(prev);
      historyRef.current = settledHistory;
      return settledHistory;
    });
    hasRestorableSnapshotRef.current = true;
    markWorkspaceEstablished();
    void flushSessionRemote();
  }
  if (j.type === "agent_question" && Array.isArray(j.questions)) {
    dispatchLifecycle({ type: "attempt-execution", execution: "awaiting-user", ...(eventTurnId ? { turnId: eventTurnId } : {}) });
    const agentKey = j.agentKey ?? "pm";
    const questions = j.questions;
    patchAgentMsg(
      agentKey,
      (m) => presentStudioQuestions(m, questions),
      eventTurnId
    );
    if (j.requestId) {
      const requestId = j.requestId;
      pendingRequestRef.current = requestId;
      setRuntimeState((prev) => ({
        ...prev,
        pendingQuestion: {
          requestId,
          agentKey,
          questions,
        },
      }));
    }
  }
  if ((j as { type?: string }).type === "agent_decision") {
    const raw = (j as { decision?: unknown }).decision;
    if (raw && typeof raw === "object" && "type" in raw && "id" in raw) {
      const decision = raw as Decision;
      const reqId = (j as { requestId?: unknown }).requestId;
      if (typeof reqId === "string" && reqId) {
        decisionRequestIdsRef.current.set(decision.id, reqId);
      }
      setPendingDecisions((prev) => (prev.some((d) => d.id === decision.id) ? prev : [...prev, decision]));
    }
  }
  if ((j as { type?: string }).type === "decision_answer") {
    dispatchLifecycle({ type: "attempt-execution", execution: "running", ...(eventTurnId ? { turnId: eventTurnId } : {}) });
    const did = (j as { decisionId?: unknown }).decisionId;
    if (typeof did === "string" && did) {
      setPendingDecisions((prev) => prev.filter((d) => d.id !== did));
      decisionRequestIdsRef.current.delete(did);
    }
  }
  const progress = j.type === "task_progress" ? parseStudioProgressActivity(j) : null;
  if (progress) {
    patchAgentMsg(null, (message) => projectStudioTaskProgress(message, progress), eventTurnId);
  }
  if (j.type === "agent_thinking" && j.agentKey) {
    const agentKey = j.agentKey;
    if (isReplay && hasReplayThinkingContent(historyRef.current, agentKey, eventTurnId)) return true;
    const done = j.done === true;
    patchAgentMsg(
      agentKey,
      (m) => ({
        ...m,
        // Provider extended-thinking is private model reasoning. Codex-style
        // Studio exposes progress/tool events, never the raw chain of thought.
        ...(done ? { thinkingDone: true } : {}),
      }),
      eventTurnId
    );
  }
  return false;
}
