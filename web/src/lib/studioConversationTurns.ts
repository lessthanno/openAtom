import type { ChatMessage } from "@/lib/types";
import { isStudioLivePhaseActivity } from "@/lib/studioActivityTimeline";

export const STUDIO_CANCELLED_STOP_COPY_ZH = "本轮执行已停止。完整执行记录和已保存的工作均已保留。";
export const STUDIO_CANCELLED_STOP_COPY_EN = "This run was stopped. The full activity history and saved work are preserved.";
export const STUDIO_CANCELLED_READONLY_STOP_COPY_ZH = "本轮只读检查已停止。完整执行记录均已保留。";
export const STUDIO_CANCELLED_READONLY_STOP_COPY_EN = "This read-only check was stopped. The full activity history is preserved.";

export type StudioConversationTurn = {
  user?: ChatMessage;
  userIndex?: number;
  assistants: Array<{ message: ChatMessage; index: number }>;
};

/**
 * One user instruction owns the assistant SSE that follows it. Later prompts
 * start a new turn instead of nesting inside the previous Failed/Completed run.
 */
export function groupStudioConversationTurns(history: ChatMessage[]): StudioConversationTurn[] {
  const turns: StudioConversationTurn[] = [];
  let current: StudioConversationTurn = { assistants: [] };

  for (let index = 0; index < history.length; index += 1) {
    const message = history[index];
    if (!message) continue;
    if (message.role === "user") {
      if (current.user || current.assistants.length > 0) turns.push(current);
      current = { user: message, userIndex: index, assistants: [] };
      continue;
    }
    current.assistants.push({ message, index });
  }

  if (current.user || current.assistants.length > 0) turns.push(current);
  return turns;
}

export function studioTurnHasLaterUserPrompt(history: ChatMessage[], assistantIndex: number): boolean {
  return history
    .slice(assistantIndex + 1)
    .some((message) => message.role === "user" && typeof message.content === "string" && message.content.trim().length > 0);
}

/** Localize stop copy for its own turn without changing stored history. */
export function studioCancelledStopCopyForDisplay(content: string | undefined, language: "zh" | "en" = "en"): string {
  const trimmed = content?.trim() ?? "";
  if (!trimmed) return "";
  if (language === "zh") {
    if (trimmed === STUDIO_CANCELLED_READONLY_STOP_COPY_EN) return STUDIO_CANCELLED_READONLY_STOP_COPY_ZH;
    return trimmed === STUDIO_CANCELLED_STOP_COPY_EN ? STUDIO_CANCELLED_STOP_COPY_ZH : content ?? "";
  }
  if (trimmed === STUDIO_CANCELLED_READONLY_STOP_COPY_ZH || trimmed === STUDIO_CANCELLED_READONLY_STOP_COPY_EN) {
    return STUDIO_CANCELLED_READONLY_STOP_COPY_EN;
  }
  if (isStudioCancelledStopCopy(trimmed) && (trimmed === STUDIO_CANCELLED_STOP_COPY_ZH || trimmed.startsWith("本轮执行已停止。"))) {
    return STUDIO_CANCELLED_STOP_COPY_EN;
  }
  return content ?? "";
}

export function isStudioCancelledStopCopy(content: string | undefined): boolean {
  const trimmed = content?.trim() ?? "";
  if (!trimmed) return false;
  return (
    trimmed === STUDIO_CANCELLED_STOP_COPY_ZH ||
    trimmed === STUDIO_CANCELLED_STOP_COPY_EN ||
    trimmed === STUDIO_CANCELLED_READONLY_STOP_COPY_ZH ||
    trimmed === STUDIO_CANCELLED_READONLY_STOP_COPY_EN ||
    trimmed.startsWith("本轮执行已停止。") ||
    /^this run was stopped\./i.test(trimmed) ||
    /^this read-only check was stopped\./i.test(trimmed)
  );
}

export function studioAssistantHasProcess(message: ChatMessage): boolean {
  const processEvents = message.activityEvents?.filter((event) => !isStudioLivePhaseActivity(event)) ?? [];
  return Boolean(
    processEvents.length ||
    message.toolCalls?.length ||
    message.files?.length ||
    message.problem ||
    message.questions?.length ||
    message.options?.length ||
    message.plan ||
    message.planDraft
  );
}

/** Cancelled with no SSE process: show the stop sentence or nothing, never chrome. */
export function studioAssistantIsEmptyCancelled(message: ChatMessage): boolean {
  if (message.role !== "assistant" || message.turnStatus !== "cancelled") return false;
  if (studioAssistantHasProcess(message)) return false;
  const content = typeof message.content === "string" ? message.content.trim() : "";
  return !content || isStudioCancelledStopCopy(content);
}

export function studioAssistantHasVisibleStream(message: ChatMessage): boolean {
  if (message.role !== "assistant") return false;
  if (studioAssistantIsEmptyCancelled(message)) return false;
  if (message.activityEvents?.some((event) => !isStudioLivePhaseActivity(event)) || message.toolCalls?.length || message.files?.length) return true;
  if (message.problem || message.questions?.length || message.options?.length || message.plan || message.planDraft) return true;
  const content = typeof message.content === "string" ? message.content.trim() : "";
  if (message.turnStatus && message.turnStatus !== "cancelled") {
    return Boolean(content) || Boolean(message.thinkingDurationMs);
  }
  return Boolean(content) && !isStudioCancelledStopCopy(content);
}

/** Extra inter-turn spacing only when a real SSE process (or a Failed /
 * Completed header) was shown. Files-only cards and empty cancelled copies
 * must not add a gap after refresh. */
export function studioAssistantHasSseDivider(message: ChatMessage): boolean {
  if (message.role !== "assistant") return false;
  if (studioAssistantIsEmptyCancelled(message)) return false;
  if (message.activityEvents?.some((event) => !isStudioLivePhaseActivity(event)) || message.toolCalls?.length) return true;
  if (message.turnStatus === "failed" && (message.problem || message.thinkingDurationMs)) return true;
  if (message.turnStatus === "completed") {
    const content = typeof message.content === "string" ? message.content.trim() : "";
    return Boolean(content || message.thinkingDurationMs);
  }
  return false;
}

export function studioTurnHasVisibleStream(turn: StudioConversationTurn): boolean {
  return turn.assistants.some(({ message }) => studioAssistantHasSseDivider(message));
}
