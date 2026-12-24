import { useCallback } from "react";
import { projectStudioToolCall, projectStudioTurnMessage, resolveStudioToolActivityId } from "@/lib/studioTurnProjection";
import { type ChatMsg } from "./session-data";
import type { useSessionState } from "./use-session-state";

export function useMessageUpdates(state: ReturnType<typeof useSessionState>, activityEventSeqRef: { current: number }) {
  const { setHistory, historyRef } = state;
  const patchAgentMsg = useCallback((key: string | null, patcher: (m: ChatMsg) => ChatMsg, turnId?: string, missingOwner: "append" | "ignore" = "append") => {
    setHistory((prev) => {
      const next = projectStudioTurnMessage(prev, { turnId, agentKey: key, missingOwner, patch: patcher });
      historyRef.current = next;
      return next;
    });
  }, []);

  const upsertToolCall = useCallback(
    (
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
    ) => {
      patchAgentMsg(
        key,
        (message) =>
          projectStudioToolCall(message, tool, {
            ...(options?.matchBy ? { matchBy: options.matchBy } : {}),
            activityId: resolveStudioToolActivityId({
              ...(tool.id ? { toolId: tool.id } : {}),
              eventId: options?.eventId,
              localSequence: ++activityEventSeqRef.current,
            }),
          }),
        turnId,
        options?.missingOwner
      );
    },
    [patchAgentMsg]
  );
  return { patchAgentMsg, upsertToolCall };
}
