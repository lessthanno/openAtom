import { flushSync } from "react-dom";
import type { WebBuildEvent } from "@atoms-demo/harness";
import { shouldRenderStudioAgentActivity } from "@/lib/studioSendState";
import { normalizeStudioToolOutput, sanitizeStudioActivityNarration } from "@/lib/studioActivityTimeline";
import { projectStudioFileDiff, projectStudioTextChunk } from "@/lib/studioTurnProjection";
import { type BuildEventState } from "./use-build-events";
import { type ApplyWebBuildEventOptions, normalizePreviewFilePath } from "./studio-runtime";

export function applyToolEvent(
  state: BuildEventState,
  j: WebBuildEvent,
  options: ApplyWebBuildEventOptions,
  eventTurnId: string | undefined,
  isReplay: boolean
) {
  const { setLogLines, activityEventSeqRef, upsertPreviewFile, patchAgentMsg, upsertToolCall } = state;
  if (j.content && !j.type) {
    const visibleContent = sanitizeStudioActivityNarration(j.content);
    if (visibleContent) {
      const activityId =
        options.eventId !== null && options.eventId !== undefined ? `text:event-${options.eventId}` : `text:local-${++activityEventSeqRef.current}`;
      patchAgentMsg("impl", (message) => projectStudioTextChunk(message, { activityId, content: visibleContent, isReplay }), eventTurnId);
    }
  }
  if ((j.type === "tool_use" || !j.type) && j.toolUse?.name) {
    const toolUse = j.toolUse;
    const agentKey = j.agentKey ?? "impl";
    if (j.agentKey && !shouldRenderStudioAgentActivity(j.agentKey)) {
      setLogLines((prev) => [...prev, `[${toolUse.name}] ${toolUse.summary ?? ""}`.trim()].slice(-400));
    } else {
      const line = `[${toolUse.name}] ${toolUse.summary ?? ""}`.trim();
      setLogLines((prev) => [...prev, line].slice(-400));
      if ((toolUse.name === "Write" || toolUse.name === "Edit" || toolUse.name === "MultiEdit") && typeof toolUse.summary === "string") {
        upsertPreviewFile(toolUse.summary, "pending");
      }
      // flushSync — force React to commit the "running" state before the
      // tool_result event (which often arrives in the same microtask) can
      // batch with it and overwrite it with "done". Without this, fast
      // tools like Read finish in < 10ms and the user never sees the
      // pulsing "Running" indicator — just a flash of "Done".
      flushSync(() => {
        upsertToolCall(
          agentKey,
          {
            ...(toolUse.id ? { id: toolUse.id } : {}),
            name: toolUse.name,
            state: "running",
            meta: {
              ...(toolUse.summary ? { summary: toolUse.summary } : {}),
            },
          },
          { eventId: options.eventId },
          eventTurnId
        );
      });
    }
  }
  if (
    j.type === "tool_output" &&
    j.toolOutput?.toolUseId &&
    typeof j.toolOutput.content === "string" &&
    (!j.agentKey || shouldRenderStudioAgentActivity(j.agentKey))
  ) {
    const output = normalizeStudioToolOutput({
      content: j.toolOutput.content,
      ...(j.toolOutput.truncated ? { truncated: true } : {}),
    });
    upsertToolCall(
      j.agentKey ?? "impl",
      {
        id: j.toolOutput.toolUseId,
        name: j.toolOutput.name,
        state: "running",
        meta: {
          output: output.content,
          outputTruncated: output.truncated,
          ...(typeof j.toolOutput.outputRevision === "number" ? { outputRevision: j.toolOutput.outputRevision } : {}),
          ...(typeof j.toolOutput.sequence === "number" ? { sequence: j.toolOutput.sequence } : {}),
        },
      },
      { matchBy: "id-only" },
      eventTurnId
    );
  }
  if (Array.isArray(j.fileDiff)) {
    patchAgentMsg(null, (message) => projectStudioFileDiff(message, j.fileDiff!), eventTurnId);
  }
  if (j.type === "tool_result" && j.toolResult && (!j.agentKey || shouldRenderStudioAgentActivity(j.agentKey))) {
    upsertToolCall(
      j.agentKey ?? "impl",
      {
        ...(typeof j.toolResult.toolUseId === "string" ? { id: j.toolResult.toolUseId } : {}),
        ...(typeof j.toolResult.name === "string" ? { name: j.toolResult.name } : {}),
        state: j.toolResult.isError ? "error" : "done",
        meta: {
          ...(typeof j.toolResult.content === "string" ? { text: j.toolResult.content } : {}),
        },
      },
      {
        matchBy: typeof j.toolResult.toolUseId === "string" ? "id-only" : "auto",
        eventId: options.eventId,
      },
      eventTurnId
    );
  }
  if (j.fileEdit?.path) {
    const editedPath = normalizePreviewFilePath(j.fileEdit.path);
    upsertPreviewFile(editedPath, "done");
    if (editedPath && editedPath !== "/") {
      // The conversation, Code tab, and final edited-files card must be
      // projections of the same durable file-edit event. Keeping this
      // only in previewFiles created two competing sources of truth and
      // made a multi-file run finish as "Edited 1 file".
      patchAgentMsg(
        null,
        (message) => {
          const previousFiles = message.files ?? [];
          if (previousFiles.some((file) => normalizePreviewFilePath(file.path) === editedPath)) return message;
          return {
            ...message,
            files: [...previousFiles, { action: "Edited", path: editedPath }],
          };
        },
        eventTurnId
      );
    }
    // Do not remount the preview iframe on every file write. Vite HMR
    // in the sandbox updates the page; remounting aborts the in-flight
    // document and flashes a blank frame (`Error: aborted`).
  }
  if (j.toolError) {
    setLogLines((prev) => [...prev, `⚠ ${j.toolError}`].slice(-400));
  }
  if (j.turnDone) {
    const turnDone = j.turnDone;
    const cost = turnDone.costUsd ?? 0;
    const durationMs =
      typeof turnDone.durationMs === "number" && Number.isFinite(turnDone.durationMs) && turnDone.durationMs > 0 ? turnDone.durationMs : undefined;
    const dur = Math.round((durationMs ?? 0) / 1000);
    setLogLines((prev) => [...prev, `Step complete · $${cost.toFixed(4)} · ${dur}s`].slice(-400));
    // `turnDone` is a provider-loop checkpoint. A Studio task can contain
    // several planner/designer/coder calls, so it must not overwrite the
    // task clock or make the UI look complete. Only the Redis-backed
    // `turn_completed` terminal event owns the user-visible duration.
  }
}
