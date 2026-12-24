import { describe, expect, it } from "vitest";

import { groupStudioConversationTurns, studioTurnHasLaterUserPrompt, studioTurnHasVisibleStream } from "@/lib/studioConversationTurns";
import type { ChatMessage } from "@/lib/types";

describe("groupStudioConversationTurns", () => {
  it("keeps each user instruction with the assistant SSE that follows it", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "", turnStatus: "failed" },
      { role: "user", content: "Hi" },
      { role: "assistant", content: "done", turnStatus: "completed" },
    ];

    expect(groupStudioConversationTurns(history)).toEqual([
      {
        user: history[0],
        userIndex: 0,
        assistants: [{ message: history[1], index: 1 }],
      },
      {
        user: history[2],
        userIndex: 2,
        assistants: [{ message: history[3], index: 3 }],
      },
    ]);
  });

  it("keeps a true retry's replacement assistant in the same user turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Build it" },
      { role: "assistant", content: "", turnStatus: "failed" },
      { role: "assistant", content: "Recovered.", turnStatus: "completed" },
    ];

    expect(groupStudioConversationTurns(history)).toEqual([
      {
        user: history[0],
        userIndex: 0,
        assistants: [
          { message: history[1], index: 1 },
          { message: history[2], index: 2 },
        ],
      },
    ]);
  });
});

describe("studioTurnHasLaterUserPrompt", () => {
  it("detects a later user prompt after a failed assistant", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "", turnStatus: "failed" },
      { role: "user", content: "Hi" },
    ];

    expect(studioTurnHasLaterUserPrompt(history, 1)).toBe(true);
    expect(studioTurnHasLaterUserPrompt(history, 2)).toBe(false);
  });
});

describe("studioTurnHasVisibleStream", () => {
  it("treats a user-only follow-up as having no SSE stream", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "新增SOL数据" },
      { role: "user", content: "阿斯顿" },
      { role: "assistant", content: "This run was stopped.", turnStatus: "cancelled" },
    ];
    const turns = groupStudioConversationTurns(history);

    expect(studioTurnHasVisibleStream(turns[0]!)).toBe(false);
    expect(studioTurnHasVisibleStream(turns[1]!)).toBe(false);
  });

  it("does not treat files-only or empty cancelled assistants as needing extra SSE spacing", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "新增ETH" },
      { role: "assistant", content: "", files: [{ action: "Edited", path: "app/page.tsx" }] },
      { role: "user", content: "Price Trend Table 我都不需要，删除" },
      { role: "assistant", content: "", turnStatus: "cancelled" },
    ];
    const turns = groupStudioConversationTurns(history);

    expect(studioTurnHasVisibleStream(turns[0]!)).toBe(false);
    expect(studioTurnHasVisibleStream(turns[1]!)).toBe(false);
  });

  it("treats a cancelled run with tools as a visible SSE stream", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "新增SOL数据" },
      {
        role: "assistant",
        content: "This run was stopped. The full activity history and saved work are preserved.",
        turnStatus: "cancelled",
        activityEvents: [{ id: "read-1", kind: "tool", name: "Read", state: "done" }],
      },
    ];
    const turns = groupStudioConversationTurns(history);

    expect(studioTurnHasVisibleStream(turns[0]!)).toBe(true);
  });
});
