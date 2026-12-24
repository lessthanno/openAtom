import { describe, expect, it, vi } from "vitest";

import { applyHistoricalStudioBuildEvent } from "@/lib/applyHistoricalStudioBuildEvent";
import type { ChatMessage } from "@/lib/types";

function createDeps(history: ChatMessage[]) {
  const historyRef = { current: history };
  const pendingCompletionSummariesRef = { current: new Map<string, string>() };
  const activityEventSeqRef = { current: 0 };
  const patchAgentMsg = vi.fn();
  const upsertToolCall = vi.fn();
  const setHistory = vi.fn((updater: (previous: ChatMessage[]) => ChatMessage[]) => {
    historyRef.current = updater(historyRef.current);
  });
  return {
    historyRef,
    pendingCompletionSummariesRef,
    deps: {
      patchAgentMsg,
      upsertToolCall,
      setHistory,
      historyRef,
      pendingCompletionSummariesRef,
      activityEventSeqRef,
      sanitizeAgentSpeakChunk: (raw: string) => raw,
      normalizePreviewFilePath: (path: string) => path.replace(/^\.\//, ""),
      stringValue: (value: unknown) => (typeof value === "string" ? value.trim() : ""),
    },
  };
}

describe("applyHistoricalStudioBuildEvent", () => {
  it("ignores a historical terminal onto a missing owner without appending under the active turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Add ETH", turnId: "turn-old" },
      { role: "user", content: "Add SOL", turnId: "turn-new" },
      { role: "assistant", content: "SOL is ready.", turnId: "turn-new" },
    ];
    const { historyRef, deps } = createDeps(history);

    applyHistoricalStudioBuildEvent(
      { type: "agent_speak", agentKey: "impl", content: "working on ETH", turnId: "turn-old" },
      { isReplay: true, eventId: 12 },
      "turn-old",
      "agent_speak",
      deps
    );

    expect(deps.patchAgentMsg).toHaveBeenCalledWith("impl", expect.any(Function), "turn-old", "ignore");
    expect(historyRef.current).toHaveLength(3);
    expect(historyRef.current[2]?.turnId).toBe("turn-new");
  });

  it("replays team-leader narration onto the matching historical speaker", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "做一个待办", turnId: "turn-old" },
      { role: "assistant", content: "", turnId: "turn-old", agent: { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#1C1917" } },
      { role: "user", content: "Add SOL", turnId: "turn-new" },
    ];
    const { historyRef, deps } = createDeps(history);

    applyHistoricalStudioBuildEvent(
      { type: "agent_speak", agentKey: "lead", content: "I will confirm the request scope first.", turnId: "turn-old" },
      { isReplay: true, eventId: 18 },
      "turn-old",
      "agent_speak",
      deps
    );

    expect(deps.patchAgentMsg).toHaveBeenCalledWith("lead", expect.any(Function), "turn-old", "ignore");
    expect(historyRef.current).toHaveLength(3);
    expect(historyRef.current[2]?.turnId).toBe("turn-new");
  });

  it("seals a historical turn_completed beside its matching user message", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Add ETH", turnId: "turn-old" },
      { role: "user", content: "Add SOL", turnId: "turn-new" },
      { role: "assistant", content: "SOL is ready.", turnId: "turn-new", turnStatus: "completed" },
    ];
    const { historyRef, deps } = createDeps(history);

    applyHistoricalStudioBuildEvent(
      {
        type: "turn_completed",
        turnId: "turn-old",
        terminalStatus: "failed",
        error: "Provider disconnected",
        summary: "ETH was not completed.",
        diagnosticId: "abcd1234",
      },
      { isReplay: true, eventId: 40 },
      "turn-old",
      "turn_completed",
      deps
    );

    expect(historyRef.current).toHaveLength(4);
    expect(historyRef.current[1]).toMatchObject({
      role: "assistant",
      turnId: "turn-old",
      turnStatus: "failed",
      problem: { diagnosticId: "abcd1234" },
    });
    expect(historyRef.current[3]?.turnId).toBe("turn-new");
  });
});
