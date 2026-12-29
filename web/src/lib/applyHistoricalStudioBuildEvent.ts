import type { WebBuildEvent } from "@atoms-demo/harness";
import type { ChatMessage } from "@/lib/types";
import {
  buildStudioCompletionFallback,
  normalizeStudioToolOutput,
  parseStudioProgressActivity,
  resolveStudioUiLanguage,
} from "@/lib/studioActivityTimeline";
import { shouldRenderStudioAgentActivity } from "@/lib/studioSendState";
import {
  findStudioTurnUserContent,
  resolveTerminalStatus,
  projectStudioFileDiff,
  projectStudioTaskProgress,
  projectStudioTerminalHistory,
  projectStudioTextChunk,
} from "@/lib/studioTurnProjection";

export type HistoricalStudioBuildEventDeps = {
  patchAgentMsg: (key: string | null, patcher: (message: ChatMessage) => ChatMessage, turnId?: string, missingOwner?: "append" | "ignore") => void;
  upsertToolCall: (
    key: string,
    tool: {
      id?: string;
      name?: string;
      state: "running" | "done" | "error";
      meta?: Record<string, unknown>;
    },
    options?: {
      matchBy?: "auto" | "id-only";
      missingOwner?: "append" | "ignore";
      eventId?: number | null;
    },
    turnId?: string
  ) => void;
  setHistory: (updater: (previous: ChatMessage[]) => ChatMessage[]) => void;
  historyRef: { current: ChatMessage[] };
  pendingCompletionSummariesRef: { current: Map<string, string> };
  activityEventSeqRef: { current: number };
  sanitizeAgentSpeakChunk: (raw: string) => string;
  normalizePreviewFilePath: (path: string) => string;
  stringValue: (value: unknown) => string;
};

/** Apply a replayed or historical SSE event onto its own turn without taking the active turn. */
export function applyHistoricalStudioBuildEvent(
  j: WebBuildEvent,
  options: { isReplay: boolean; eventId?: number | null },
  eventTurnId: string | undefined,
  eventType: string | undefined,
  deps: HistoricalStudioBuildEventDeps
): void {
  const {
    patchAgentMsg,
    upsertToolCall,
    setHistory,
    historyRef,
    pendingCompletionSummariesRef,
    activityEventSeqRef,
    sanitizeAgentSpeakChunk,
    normalizePreviewFilePath,
    stringValue,
  } = deps;
  const isReplay = options.isReplay;

  // A session stream contains historical turns as well as the current
  // one. A historical terminal may enrich its existing message from the
  // atomic terminal snapshot, but it must never append beneath or take
  // lifecycle ownership from the active turn.
  if (eventTurnId && eventType !== "turn_completed") {
    const historicalActivityId =
      options.eventId !== null && options.eventId !== undefined ? `text:event-${options.eventId}` : `text:local-${++activityEventSeqRef.current}`;
    if (eventType === "agent_enter" && j.agent && shouldRenderStudioAgentActivity(j.agent.key)) {
      const agent = j.agent;
      setHistory((previousHistory) => {
        if (previousHistory.some((message) => message.role === "assistant" && message.turnId === eventTurnId && message.agent?.key === agent.key)) {
          return previousHistory;
        }
        const nextHistory = [
          ...previousHistory,
          {
            role: "assistant" as const,
            content: "",
            turnId: eventTurnId,
            agent: {
              key: agent.key,
              name: agent.name,
              role: agent.role,
              initial: agent.initial,
              color: agent.color,
              ...(typeof j.mission === "string" ? { mission: j.mission } : {}),
            },
          },
        ];
        historyRef.current = nextHistory;
        return nextHistory;
      });
    }
    const historicalContent =
      eventType === "agent_speak" && shouldRenderStudioAgentActivity(j.agentKey) && typeof j.content === "string"
        ? sanitizeAgentSpeakChunk(j.content)
        : j.content && !eventType
          ? j.content
          : "";
    if (historicalContent) {
      patchAgentMsg(
        shouldRenderStudioAgentActivity(j.agentKey) ? (j.agentKey ?? "impl") : "impl",
        (message) => projectStudioTextChunk(message, { activityId: historicalActivityId, content: historicalContent, isReplay }),
        eventTurnId,
        "ignore"
      );
    }
    if (eventType === "agent_question" && Array.isArray(j.questions) && j.agentKey) {
      patchAgentMsg(
        j.agentKey,
        (message) => ({
          ...message,
          questions: j.questions as NonNullable<ChatMessage["questions"]>,
        }),
        eventTurnId,
        "ignore"
      );
    }
    if (eventType === "plan" && j.plan && typeof j.plan.summary === "string" && j.plan.summary.trim()) {
      const summary = j.plan.summary.trim();
      const status = j.plan.status === "approved" ? "approved" : "awaiting_approval";
      patchAgentMsg(
        "lead",
        (message) => ({
          ...message,
          planDraft: {
            summary,
            status,
            ...(typeof j.requestId === "string" && j.requestId ? { requestId: j.requestId } : {}),
          },
        }),
        eventTurnId,
        "ignore"
      );
    }
    const historicalProgress = eventType === "task_progress" ? parseStudioProgressActivity(j) : null;
    if (historicalProgress) {
      patchAgentMsg(null, (message) => projectStudioTaskProgress(message, historicalProgress), eventTurnId, "ignore");
    }
    if ((eventType === "tool_use" || !eventType) && j.toolUse?.name && (!j.agentKey || shouldRenderStudioAgentActivity(j.agentKey))) {
      upsertToolCall(
        j.agentKey ?? "impl",
        {
          ...(j.toolUse.id ? { id: j.toolUse.id } : {}),
          name: j.toolUse.name,
          state: "running",
          meta: { ...(j.toolUse.summary ? { summary: j.toolUse.summary } : {}) },
        },
        { missingOwner: "ignore", eventId: options.eventId },
        eventTurnId
      );
    }
    if (
      eventType === "tool_output" &&
      j.toolOutput?.toolUseId &&
      typeof j.toolOutput.content === "string" &&
      (!j.agentKey || shouldRenderStudioAgentActivity(j.agentKey))
    ) {
      const output = normalizeStudioToolOutput({ content: j.toolOutput.content, ...(j.toolOutput.truncated ? { truncated: true } : {}) });
      upsertToolCall(
        j.agentKey ?? "impl",
        {
          id: j.toolOutput.toolUseId,
          name: j.toolOutput.name,
          state: "running",
          meta: {
            output: output.content,
            outputTruncated: output.truncated,
            outputRevision: j.toolOutput.outputRevision,
            sequence: j.toolOutput.sequence,
          },
        },
        { matchBy: "id-only", missingOwner: "ignore" },
        eventTurnId
      );
    }
    if (eventType === "tool_result" && j.toolResult && (!j.agentKey || shouldRenderStudioAgentActivity(j.agentKey))) {
      upsertToolCall(
        j.agentKey ?? "impl",
        {
          ...(j.toolResult.toolUseId ? { id: j.toolResult.toolUseId } : {}),
          ...(j.toolResult.name ? { name: j.toolResult.name } : {}),
          state: j.toolResult.isError ? "error" : "done",
          meta: { ...(typeof j.toolResult.content === "string" ? { text: j.toolResult.content } : {}) },
        },
        { matchBy: j.toolResult.toolUseId ? "id-only" : "auto", missingOwner: "ignore", eventId: options.eventId },
        eventTurnId
      );
    }
    if (eventType === "agent_tool" && shouldRenderStudioAgentActivity(j.agentKey) && j.tool && j.state && typeof j.meta?.toolUseId === "string") {
      upsertToolCall(
        j.agentKey!,
        {
          id: j.meta.toolUseId,
          name: j.tool,
          state: j.state,
          meta: { ...(j.meta.text ? { text: j.meta.text } : {}), ...(j.meta.summary ? { summary: j.meta.summary } : {}) },
        },
        { missingOwner: "ignore" },
        eventTurnId
      );
    }
    if (Array.isArray(j.fileDiff)) {
      patchAgentMsg(null, (message) => projectStudioFileDiff(message, j.fileDiff!), eventTurnId, "ignore");
    }
    if (j.fileEdit?.path) {
      const editedPath = normalizePreviewFilePath(j.fileEdit.path);
      if (editedPath && editedPath !== "/") {
        patchAgentMsg(
          null,
          (message) => {
            const previousFiles = message.files ?? [];
            if (previousFiles.some((file) => normalizePreviewFilePath(file.path) === editedPath)) return message;
            return { ...message, files: [...previousFiles, { action: "Edited", path: editedPath }] };
          },
          eventTurnId,
          "ignore"
        );
      }
    }
    if (eventType === "agent_done" && j.agentKey === "impl") {
      const doneSummary = typeof j.summary === "string" ? j.summary.trim() : "";
      if (doneSummary) pendingCompletionSummariesRef.current.set(eventTurnId, doneSummary);
      patchAgentMsg(
        "impl",
        (message) => ({
          ...message,
          activityEvents: (message.activityEvents ?? []).map((event) =>
            event.kind === "tool" && event.state === "running" ? { ...event, state: "done" as const } : event
          ),
          toolCalls: (message.toolCalls ?? []).map((tool) => (tool.state === "running" ? { ...tool, state: "done" as const } : tool)),
        }),
        eventTurnId,
        "ignore"
      );
    }
  }
  if (eventType === "turn_completed" && eventTurnId) {
    const historicalFiles = Array.isArray(j.fileDiff) ? j.fileDiff : undefined;
    const historicalError = typeof j.error === "string" ? j.error.trim() : "";
    const historicalDiagnosticId = stringValue((j as { diagnosticId?: unknown }).diagnosticId);
    const historicalStatus = resolveTerminalStatus(j.terminalStatus, historicalError);
    const historicalCode = stringValue((j as { code?: unknown }).code);
    const historicalSummary =
      typeof j.summary === "string" && j.summary.trim()
        ? j.summary.trim()
        : historicalStatus === "completed"
          ? pendingCompletionSummariesRef.current.get(eventTurnId)
          : undefined;
    setHistory((previousHistory) => {
      const existingFiles = [...previousHistory].reverse().find((message) => message.role === "assistant" && message.turnId === eventTurnId)?.files;
      const targetUserContent = findStudioTurnUserContent(previousHistory, eventTurnId);
      const ownerIndex = previousHistory.findIndex((entry) => entry.turnId === eventTurnId);
      const language = resolveStudioUiLanguage(
        typeof targetUserContent === "string" ? targetUserContent : "",
        ownerIndex < 0 ? [] : previousHistory.slice(0, ownerIndex)
      );
      const nextHistory = projectStudioTerminalHistory(previousHistory, {
        turnId: eventTurnId,
        missingOwner: "insert-after-user",
        ...(historicalFiles !== undefined ? { fileDiff: historicalFiles } : {}),
        completion: {
          ...(typeof j.durationMs === "number" && Number.isFinite(j.durationMs) ? { durationMs: j.durationMs } : {}),
          ...(historicalError ? { error: historicalError } : {}),
          status: historicalStatus,
          ...(historicalCode ? { code: historicalCode } : {}),
          ...(historicalSummary ? { summary: historicalSummary } : {}),
          ...(historicalDiagnosticId ? { diagnosticId: historicalDiagnosticId } : {}),
          language: language,
          emptySummary: buildStudioCompletionFallback(existingFiles, language),
        },
      });
      historyRef.current = nextHistory;
      return nextHistory;
    });
    pendingCompletionSummariesRef.current.delete(eventTurnId);
  }
}
