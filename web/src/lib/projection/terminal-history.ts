import { resolveStudioUiLanguage, withoutStudioLivePhaseActivity } from "@/lib/studioActivityTimeline";
import { STUDIO_CANCELLED_STOP_COPY_EN } from "@/lib/studioConversationTurns";
import { isStudioCompletionGateIssue, isStudioNoSourceChangeIssue } from "@atoms-demo/harness/studio/failure-summary";
import type { ChatMessage } from "@/lib/types";
import { type StudioProjectedTurnCompletion, type StudioProjectedFileDiff } from "./projection-types";
import { projectStudioTurnCompletion } from "./turn-completion";
import { projectStudioFileDiff } from "./tool-events";

/** Seal one Studio turn even when reconnect replay starts after `agent_enter`
 * has fallen out of the event window and persisted history has only the user
 * message. Terminal truth must not depend on an earlier UI marker. */

export function projectStudioTerminalHistory(
  history: ChatMessage[],
  input: {
    turnId?: string;
    completion: StudioProjectedTurnCompletion;
    fileDiff?: StudioProjectedFileDiff[];
    missingOwner?: "append" | "insert-after-user" | "ignore";
    /** @deprecated Use missingOwner. Retained while persisted callers migrate. */
    appendIfMissing?: boolean;
  }
): ChatMessage[] {
  const sealTurn = (message: ChatMessage) =>
    projectStudioTurnCompletion(input.fileDiff !== undefined ? projectStudioFileDiff(message, input.fileDiff) : message, input.completion);
  let targetIndex = -1;
  let implIndex = -1;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message?.role !== "assistant" || (input.turnId && message.turnId !== input.turnId)) continue;
    if (targetIndex < 0) targetIndex = index;
    if (message.agent?.key === "impl") {
      implIndex = index;
      break;
    }
  }
  if (implIndex >= 0) targetIndex = implIndex;
  if (targetIndex < 0) {
    const missingOwner = input.missingOwner ?? (input.appendIfMissing === false ? "ignore" : "append");
    if (missingOwner === "ignore") return history;
    const terminalOwner = sealTurn({
      role: "assistant",
      content: "",
      ...(input.turnId ? { turnId: input.turnId } : {}),
    });
    const userIndex = input.turnId ? history.findIndex((message) => message.role === "user" && message.turnId === input.turnId) : -1;
    if (missingOwner === "insert-after-user" && userIndex < 0) return history;
    if (userIndex < 0) return [...history, terminalOwner];
    return [...history.slice(0, userIndex + 1), terminalOwner, ...history.slice(userIndex + 1)];
  }
  return history.map((message, index) => (index === targetIndex ? sealTurn(message) : message));
}

const LEGACY_STUDIO_TERMINAL_FAILURE_RE =
  /(?:\b(?:database|browser|code|deploy|delivery|build|completion)\s+gate failed\b|studio completion verification failed|completion-gate-failed|failed to produce a verified renderable app|render verification did not pass)/i;

const LEGACY_GENERIC_BUILD_FAILURE_RE = /(?:atoms|openAtom) couldn't complete and verify this build|retry this instruction/i;

function isPersistedCompletionGateProblem(problem: ChatMessage["problem"]): boolean {
  if (!problem || problem.kind !== "studio-error") return false;
  const text = `${problem.title ?? ""} ${problem.message ?? ""}`;
  if (problem.title === "Verification incomplete" || problem.title === "Verification found issues" || problem.title === "检查发现问题") return true;
  if (problem.title === "Build failed" && LEGACY_GENERIC_BUILD_FAILURE_RE.test(problem.message ?? "")) return true;
  return isStudioCompletionGateIssue(text);
}

function normalizePersistedStudioProblem(message: ChatMessage, language: "zh" | "en" = "en"): ChatMessage {
  const problem = message.problem?.kind === "studio-error" ? message.problem : undefined;
  const content = typeof message.content === "string" ? message.content : "";
  const text = `${problem?.title ?? ""} ${problem?.message ?? ""} ${content}`;
  if (message.turnStatus === "cancelled" || (message.turnStatus === "failed" && problem?.code && problem.action === "retry-turn")) return message;
  const noSourceIssue = isStudioNoSourceChangeIssue(text);
  const gateFromProblem = isPersistedCompletionGateProblem(message.problem);
  // Legacy clients wrote an explicit gate failure as a completed message.
  // The general error classifier also matches positive summaries like "passed render verification".
  const gateFromCompletedContent =
    message.turnStatus === "completed" &&
    !/(?:verification failed|gate failed|verification did not pass)[\s\S]{0,140}\b(?:but |then |now |finally |later )+(?:it |the check |the page )?(?:passed|succeeded)\b/i.test(content) &&
    (noSourceIssue || LEGACY_STUDIO_TERMINAL_FAILURE_RE.test(content) || /render verification failed|未通过交互与页面渲染验证|应用检查未通过/i.test(content));
  const gateFromInterruptedTitle =
    Boolean(problem) && (problem?.title === "构建中断" || problem?.title === "Build interrupted") && isStudioCompletionGateIssue(text);
  if (!gateFromProblem && !gateFromCompletedContent && !gateFromInterruptedTitle) return message;
  const gateError = noSourceIssue ? "The implementation produced no current-turn source changes." : "Studio completion verification failed.";
  return projectStudioTurnCompletion(
    { ...message, problem: problem?.state === "superseded" || problem?.state === "resolved" ? problem : undefined, turnStatus: undefined },
    {
      status: "failed",
      error: gateError,
      // Preserve an existing public browser diagnostic across legacy hydration.
      ...(message.turnStatus === "failed" && /^Browser (verification|check) failed\b/i.test(problem?.message ?? "")
        ? { summary: problem?.message } : {}),
      language,
      ...(message.thinkingDurationMs !== undefined ? { durationMs: message.thinkingDurationMs } : {}),
      ...(problem?.diagnosticId ? { diagnosticId: problem.diagnosticId } : {}),
    }
  );
}

/** Older clients persisted a successful-looking activity message followed by
 * a standalone terminal error. Reconcile that pair during hydration so replay
 * has the same single failed turn produced by the current live projection. */

export function reconcileStudioTerminalHistory(messages: ChatMessage[]): ChatMessage[] {
  const reconciled: ChatMessage[] = [];
  let lastUserContent = "";
  for (let index = 0; index < messages.length; index += 1) {
    const currentRaw = messages[index];
    if (currentRaw?.role === "user" && typeof currentRaw.content === "string") lastUserContent = currentRaw.content;
    const current = currentRaw ? normalizePersistedStudioProblem(currentRaw, resolveStudioUiLanguage(lastUserContent)) : undefined;
    const next = messages[index + 1];
    const hasRunActivity = Boolean(current?.activityEvents?.length || current?.toolCalls?.length);
    const standaloneFailure =
      current?.role === "assistant" &&
      !current.turnStatus &&
      hasRunActivity &&
      next?.role === "assistant" &&
      (!current.turnId || !next.turnId || current.turnId === next.turnId) &&
      !next.turnStatus &&
      !next.activityEvents?.length &&
      LEGACY_STUDIO_TERMINAL_FAILURE_RE.test(next.content.trim());
    if (standaloneFailure) {
      reconciled.push(
        projectStudioTurnCompletion(current, {
          status: "failed",
          language: resolveStudioUiLanguage(lastUserContent),
          ...(current.thinkingDurationMs !== undefined ? { durationMs: current.thinkingDurationMs } : {}),
          error: next.content,
        })
      );
      index += 1;
      continue;
    }
    if (current) reconciled.push(current);
  }
  const compacted: ChatMessage[] = [];
  let hasStructuredTerminalInAttempt = false;
  let terminalTurnId: string | undefined;
  for (const message of reconciled) {
    if (message.role === "user") {
      hasStructuredTerminalInAttempt = false;
      compacted.push(message);
      continue;
    }
    if (message.turnStatus && (message.activityEvents?.length || message.toolCalls?.length)) {
      hasStructuredTerminalInAttempt = true;
      terminalTurnId = message.turnId;
      compacted.push(message);
      continue;
    }
    const isRedundantStandaloneFailure =
      hasStructuredTerminalInAttempt &&
      (!terminalTurnId || !message.turnId || terminalTurnId === message.turnId) &&
      !message.turnStatus &&
      !message.activityEvents?.length &&
      !message.toolCalls?.length &&
      LEGACY_STUDIO_TERMINAL_FAILURE_RE.test(message.content.trim());
    if (!isRedundantStandaloneFailure) compacted.push(message);
  }

  return compacted.map((message, index) => {
    const hasRunActivity = Boolean(message.activityEvents?.length || message.toolCalls?.length);
    const laterUser = compacted.slice(index + 1).some((item) => item.role === "user" && typeof item.content === "string" && item.content.trim().length > 0);
    const priorUser = [...compacted.slice(0, index)].reverse().find((item) => item.role === "user");
    const language = resolveStudioUiLanguage(typeof priorUser?.content === "string" ? priorUser.content : "");
    let next = message;
    // A planner hands off to the engineer in the same turn. A later prompt
    // must not turn that successful handoff into a second, failed build.
    const handedOff = message.role === "assistant" && message.agent?.key === "lead" && (!message.planDraft || message.planDraft.status === "approved") &&
      !!message.turnId && compacted.slice(index + 1).some((reply) =>
        reply.role === "assistant" && reply.turnId === message.turnId && reply.agent?.key === "impl" && !!reply.turnStatus
      );
    if (handedOff && (!message.turnStatus || (message.turnStatus === "failed" && message.problem?.code === "STUDIO_TURN_FAILED"))) {
      return { ...message, turnStatus: undefined, problem: undefined, thinkingDurationMs: undefined };
    }
    if (message.role === "assistant" && !message.turnStatus && hasRunActivity && laterUser) {
      next = projectStudioTurnCompletion(message, {
        error: "This run ended before the task finished.",
        language,
        ...(message.thinkingDurationMs !== undefined ? { durationMs: message.thinkingDurationMs } : {}),
      });
    }
    if (next.role !== "assistant" || next.turnStatus !== "cancelled") return next;
    const activityEvents = withoutStudioLivePhaseActivity(next.activityEvents);
    const content = typeof next.content === "string" ? next.content.trim() : "";
    return {
      ...next,
      activityEvents,
      content: content || STUDIO_CANCELLED_STOP_COPY_EN,
    };
  });
}
