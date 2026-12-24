import { describe, expect, it } from "vitest";
import {
  findStudioTurnUserContent,
  isStudioEventFromDifferentActiveTurn,
  projectStudioTextChunk,
  projectStudioToolCall,
  projectStudioTurnMessage,
} from "@/lib/studioTurnProjection";
import type { ChatMessage } from "@/lib/types";

describe("StudioTurnProjection", () => {
  it("keeps events from another turn from taking over the active task", () => {
    expect(
      isStudioEventFromDifferentActiveTurn({
        activeTurnId: "turn-new",
        eventTurnId: "turn-old",
        eventType: "turn_completed",
      })
    ).toBe(true);
    expect(
      isStudioEventFromDifferentActiveTurn({
        activeTurnId: "turn-new",
        eventType: "turn_completed",
        isReplay: true,
      })
    ).toBe(true);
    expect(
      isStudioEventFromDifferentActiveTurn({
        activeTurnId: "turn-new",
        eventType: "tool_use",
        isReplay: true,
      })
    ).toBe(true);
    expect(
      isStudioEventFromDifferentActiveTurn({
        activeTurnId: "turn-new",
        eventType: "tool_use",
        isReplay: false,
      })
    ).toBe(false);
    expect(
      isStudioEventFromDifferentActiveTurn({
        activeTurnId: "turn-new",
        eventTurnId: "turn-new",
        eventType: "turn_completed",
      })
    ).toBe(false);
  });

  it("binds a legacy live terminal without a turn id to the sole active turn", () => {
    expect(
      isStudioEventFromDifferentActiveTurn({
        activeTurnId: "turn-current",
        eventType: "turn_completed",
        isReplay: false,
      })
    ).toBe(false);
  });

  it("projects live and replay events into the assistant message with the same turnId", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "build" },
      { role: "assistant", content: "", turnId: "turn-1", agent: { key: "impl", name: "Atoms", role: "Studio", initial: "X", color: "#0BF0A6" } },
    ];
    const next = projectStudioTurnMessage(history, {
      turnId: "turn-1",
      agentKey: "impl",
      patch: (message) => projectStudioToolCall(message, { id: "tool-1", name: "Bash", state: "running" }, { activityId: "tool:tool-1" }),
    });
    expect(next[1]?.toolCalls).toEqual([{ id: "tool-1", name: "Bash", state: "running", meta: {} }]);
  });

  it("does not let the engineer overwrite the team leader bubble", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "做一个待办", turnId: "turn-1" },
      { role: "assistant", content: "", turnId: "turn-1", agent: { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#1C1917" } },
    ];
    const next = projectStudioTurnMessage(history, {
      turnId: "turn-1",
      agentKey: "impl",
      patch: (message) => ({ ...message, content: "implementing" }),
    });
    expect(next).toHaveLength(3);
    expect(next[1]?.agent?.key).toBe("lead");
    expect(next[1]?.content).toBe("");
    expect(next[2]?.agent?.key).toBe("impl");
    expect(next[2]?.content).toBe("implementing");
  });

  it("creates the turn owner when an SSE event arrives before agent_enter", () => {
    const next = projectStudioTurnMessage([{ role: "user", content: "Add ETH" }], {
      turnId: "turn-2",
      agentKey: "impl",
      patch: (message) =>
        projectStudioToolCall(message, { id: "tool-2", name: "Edit", state: "done", meta: { summary: "app/page.tsx" } }, { activityId: "tool:tool-2" }),
    });

    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({
      role: "assistant",
      turnId: "turn-2",
      toolCalls: [{ id: "tool-2", state: "done" }],
      activityEvents: [{ id: "tool:tool-2", state: "done" }],
    });
  });

  it("inserts a replayed owner beside its turn instead of below a newer turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "old request", turnId: "turn-old" },
      { role: "user", content: "new request", turnId: "turn-new" },
      { role: "assistant", content: "", turnId: "turn-new" },
    ];

    const next = projectStudioTurnMessage(history, {
      turnId: "turn-old",
      agentKey: "impl",
      patch: (message) => projectStudioTextChunk(message, { activityId: "text:old", content: "Old activity", isReplay: true }),
    });

    expect(next.map((message) => `${message.role}:${message.turnId}`)).toEqual(["user:turn-old", "assistant:turn-old", "user:turn-new", "assistant:turn-new"]);
  });

  it("does not append an unmatched historical event beneath the active turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "new request", turnId: "turn-new" },
      { role: "assistant", content: "New activity", turnId: "turn-new" },
    ];

    const next = projectStudioTurnMessage(history, {
      turnId: "turn-old",
      agentKey: "impl",
      missingOwner: "ignore",
      patch: (message) => projectStudioTextChunk(message, { activityId: "text:old", content: "Late old activity", isReplay: true }),
    });

    expect(next).toBe(history);
  });

  it("resolves a replayed turn's own request instead of the newest request", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "给旧页面增加价格" },
      { role: "assistant", content: "Old activity", turnId: "turn-old" },
      { role: "user", content: "Build the new page", turnId: "turn-new" },
      { role: "assistant", content: "New activity", turnId: "turn-new" },
    ];

    expect(findStudioTurnUserContent(history, "turn-old")).toBe("给旧页面增加价格");
    expect(findStudioTurnUserContent(history, "turn-new")).toBe("Build the new page");
    expect(findStudioTurnUserContent(history, "missing")).toBe("");
  });
});
