import { localizeLegacyStudioChromeCopy } from "../studioLegacyChromeCopy";
import { completeStudioActivity } from "@/lib/studioActivityTimeline";
import { STUDIO_CANCELLED_STOP_COPY_EN, STUDIO_CANCELLED_STOP_COPY_ZH } from "@/lib/studioConversationTurns";
import {
  buildStudioFailureSummary,
  isStudioCompletionGateIssue,
  isStudioNoSourceChangeIssue,
  isStudioVerificationIssue,
} from "@atoms-demo/harness/studio/failure-summary";
import type { ChatMessage } from "@/lib/types";
import { type StudioProjectedTurnCompletion } from "./projection-types";
export function resolveTerminalStatus(status: string | undefined, error: string) {
  if (status === "cancelled") return "cancelled";
  return status === "failed" || error.trim() ? "failed" : "completed";
}

export function projectStudioTerminalProblem(
  error: string,
  summary?: string,
  language: "zh" | "en" = "en",
  identity: { turnId?: string; attemptId?: string; diagnosticId?: string; code?: string } = {}
): NonNullable<ChatMessage["problem"]> {
  const safeSummary = localizeLegacyStudioChromeCopy(summary?.trim(), language) || buildStudioFailureSummary(error, language);
  const shared = {
    code:
      identity.code ?? (isStudioCompletionGateIssue(error) || isStudioCompletionGateIssue(safeSummary) ? "STUDIO_VERIFICATION_FAILED" : "STUDIO_TURN_FAILED"),
    owner: "agent" as const,
    surface: "conversation" as const,
    state: "active" as const,
    action: "retry-turn" as const,
    ...(identity.turnId ? { id: `agent:${identity.turnId}` } : {}),
    ...(identity.attemptId ? { attemptId: identity.attemptId } : {}),
    ...(identity.turnId ? { turnId: identity.turnId } : {}),
    ...(identity.diagnosticId ? { diagnosticId: identity.diagnosticId } : {}),
  };
  if (isStudioNoSourceChangeIssue(error) || isStudioNoSourceChangeIssue(safeSummary)) {
    return {
      ...shared,
      kind: "studio-error",
      title: language === "zh" ? "应用未保存完成" : "App save did not finish",
      message: safeSummary,
    };
  }
  if (identity.code === "STUDIO_VERIFICATION_FAILED" || isStudioVerificationIssue(error) || isStudioVerificationIssue(safeSummary)) {
    return {
      ...shared,
      kind: "studio-error",
      title: language === "zh" ? "检查发现问题" : "Verification found issues",
      message: safeSummary,
    };
  }
  return {
    ...shared,
    kind: "studio-error",
    title: language === "zh" ? "构建中断" : "Build interrupted",
    message: safeSummary,
  };
}

function shouldKeepFailedTurnContent(content: string, error: string, summary?: string): boolean {
  const value = content.trim();
  if (!value) return false;
  if (value === error.trim()) return false;
  if (summary && value === summary.trim()) return false;
  if (isStudioCompletionGateIssue(value) || isStudioNoSourceChangeIssue(value) || isStudioVerificationIssue(value)) return false;
  return true;
}

/** `turn_completed` is the only user-visible terminal boundary. Applying the
 * same pure projection during live delivery and replay keeps the authoritative
 * summary, task duration, and settled tool states stable and idempotent. */

export function projectStudioTurnCompletion(message: ChatMessage, completion: StudioProjectedTurnCompletion): ChatMessage {
  if (message.turnStatus === "cancelled" && completion.status !== "cancelled") return message;
  const completionDurationMs =
    typeof completion.durationMs === "number" && Number.isFinite(completion.durationMs) && completion.durationMs >= 0 ? completion.durationMs : undefined;
  const startedAt =
    typeof message.turnStartedAt === "number" && Number.isFinite(message.turnStartedAt) && message.turnStartedAt > 0 ? message.turnStartedAt : undefined;
  const existingDurationMs =
    typeof message.thinkingDurationMs === "number" && Number.isFinite(message.thinkingDurationMs) && message.thinkingDurationMs >= 0
      ? message.thinkingDurationMs
      : undefined;
  const durationMs = completionDurationMs ?? existingDurationMs ?? (startedAt !== undefined ? Math.max(0, Date.now() - startedAt) : undefined);
  const terminalError = completion.error?.trim() ?? "";
  const failed = resolveTerminalStatus(completion.status, terminalError) === "failed";
  if (failed) {
    // A replay may fill in missing diagnostics but cannot revive a retired
    // retry action. The new attempt has a different server turn ID.
    const previous = message.problem;
    const retired = previous?.state === "superseded" || previous?.state === "resolved";
    const problem = projectStudioTerminalProblem(terminalError, completion.summary, completion.language, {
      turnId: message.turnId,
      diagnosticId: completion.diagnosticId ?? previous?.diagnosticId,
      code: completion.code ?? previous?.code,
    });
    return {
      ...message,
      // Failure is an appended terminal state, never a replacement for the
      // SSE transcript accumulated earlier in the same turn.
      content: shouldKeepFailedTurnContent(message.content ?? "", terminalError, completion.summary) ? (message.content ?? "") : "",
      contentFinalized: true,
      turnStatus: "failed",
      problem: retired ? { ...problem, state: previous.state, action: "none" } : problem,
      activityEvents: (message.activityEvents ?? []).map((event) =>
        event.kind === "tool" && event.state === "running"
          ? { ...event, state: "error" as const }
          : event.kind === "progress" && event.state === "running"
            ? { ...event, state: "failed" as const }
            : event
      ),
      toolCalls: (message.toolCalls ?? []).map((tool) => (tool.state === "running" ? { ...tool, state: "error" as const } : tool)),
      ...(durationMs !== undefined ? { thinkingDurationMs: durationMs } : {}),
    };
  }

  if (completion.status === "cancelled") {
    const terminalFallback = message.contentFinalized === true || !message.activityEvents?.length ? (message.content ?? "") : "";
    const cancelled = completeStudioActivity(
      message.activityEvents,
      terminalFallback,
      completion.summary,
      completion.emptySummary || (completion.language === "zh" ? STUDIO_CANCELLED_STOP_COPY_ZH : STUDIO_CANCELLED_STOP_COPY_EN)
    );
    return {
      ...message,
      content: cancelled.finalContent,
      contentFinalized: true,
      turnStatus: "cancelled",
      problem: undefined,
      activityEvents: cancelled.activityEvents.map((event) =>
        event.kind === "tool" && event.state === "running"
          ? { ...event, state: "error" as const }
          : event.kind === "progress" && event.state === "running"
            ? { ...event, state: "cancelled" as const }
            : event
      ),
      toolCalls: (message.toolCalls ?? []).map((tool) => (tool.state === "running" ? { ...tool, state: "error" as const } : tool)),
      ...(durationMs !== undefined ? { thinkingDurationMs: durationMs } : {}),
    };
  }

  // `content` is a compatibility transcript while the turn is active. Once a
  // structured timeline exists, only a trailing activity segment or the
  // authoritative agent_done summary may become the public answer. A terminal
  // replay may reuse content only after an earlier terminal projection marked
  // it finalized.
  const terminalFallback = message.contentFinalized === true || !message.activityEvents?.length ? (message.content ?? "") : "";
  const completed = completeStudioActivity(message.activityEvents, terminalFallback, completion.summary, completion.emptySummary);
  return {
    ...message,
    content: completed.finalContent,
    contentFinalized: true,
    turnStatus: "completed",
    problem: undefined,
    activityEvents: completed.activityEvents.map((event) =>
      event.kind === "tool" && event.state === "running"
        ? { ...event, state: "done" as const }
        : event.kind === "progress" && event.state === "running"
          ? { ...event, state: "completed" as const }
          : event
    ),
    toolCalls: (message.toolCalls ?? []).map((tool) => (tool.state === "running" ? { ...tool, state: "done" as const } : tool)),
    ...(durationMs !== undefined ? { thinkingDurationMs: durationMs } : {}),
  };
}
