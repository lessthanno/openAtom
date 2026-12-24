import { describe, expect, it } from "vitest";
import { projectStudioTerminalHistory, projectStudioToolCall, resolveStudioToolActivityId, projectStudioTurnMessage } from "@/lib/studioTurnProjection";
import type { ChatMessage } from "@/lib/types";

describe("StudioTurnProjection", () => {
  it("does not let a legacy event without turnId cross the latest user boundary", () => {
    const history: ChatMessage[] = [
      {
        role: "assistant",
        content: "OLD SUMMARY",
        contentFinalized: true,
        turnId: "old",
        agent: { key: "impl", name: "Implementation", role: "Coder" },
      },
      { role: "user", content: "Add Review notes", turnId: "new" },
      { role: "assistant", content: "", turnId: "new" },
    ];

    const projected = projectStudioTurnMessage(history, {
      agentKey: "impl",
      missingOwner: "ignore",
      patch: (message) => ({ ...message, content: "CURRENT" }),
    });

    expect(projected).toEqual(history);
  });

  it("appends a durable completed turn when replay no longer contains agent_enter", () => {
    const history: ChatMessage[] = [{ role: "user", content: "Build the app" }];

    const next = projectStudioTerminalHistory(history, {
      turnId: "turn-success",
      completion: { durationMs: 590_665, summary: "The app is ready." },
    });

    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({
      role: "assistant",
      turnId: "turn-success",
      turnStatus: "completed",
      contentFinalized: true,
      content: "The app is ready.",
      thinkingDurationMs: 590_665,
    });
  });

  it("restores the authoritative summary and files from the terminal event alone", () => {
    const next = projectStudioTerminalHistory([{ role: "user", content: "Add ETH" }], {
      turnId: "turn-2",
      fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 12, deletions: 2 }],
      completion: { durationMs: 47_000, summary: "ETH pricing is now included." },
    });

    expect(next[1]).toMatchObject({
      role: "assistant",
      turnId: "turn-2",
      turnStatus: "completed",
      content: "ETH pricing is now included.",
      files: [{ path: "app/page.tsx", action: "Edited", additions: 12, deletions: 2 }],
    });
  });

  it("does not append an unmatched historical terminal beneath a newer turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "old request" },
      { role: "user", content: "new request" },
      { role: "assistant", content: "", turnId: "turn-new" },
    ];

    const next = projectStudioTerminalHistory(history, {
      turnId: "turn-old",
      appendIfMissing: false,
      completion: { error: "old build failed" },
    });

    expect(next).toBe(history);
    expect(next.some((message) => message.turnStatus === "failed")).toBe(false);
  });

  it("inserts a terminal-only historical replay beside its matching user turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Add ETH", turnId: "turn-old" },
      { role: "user", content: "Add SOL", turnId: "turn-new" },
      { role: "assistant", content: "SOL is ready.", turnId: "turn-new", turnStatus: "completed" },
    ];

    const next = projectStudioTerminalHistory(history, {
      turnId: "turn-old",
      missingOwner: "insert-after-user",
      fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 8, deletions: 1 }],
      completion: { status: "failed", error: "Provider disconnected", summary: "ETH was not completed." },
    });

    expect(next).toHaveLength(4);
    expect(next[1]).toMatchObject({
      role: "assistant",
      turnId: "turn-old",
      turnStatus: "failed",
      files: [{ path: "app/page.tsx", action: "Edited", additions: 8, deletions: 1 }],
    });
    expect(next[1]?.problem).toMatchObject({ action: "retry-turn", message: "ETH was not completed." });
    expect(next[3]).toBe(history[2]);
  });

  it("persists a stable failed-problem identity on the owning turn", () => {
    const next = projectStudioTerminalHistory([{ role: "user", content: "Add ETH", turnId: "turn-1" }], {
      turnId: "turn-1",
      completion: { status: "failed", error: "Provider disconnected", summary: "ETH was not completed." },
    });

    expect(next[1]?.problem).toMatchObject({
      id: "agent:turn-1",
      turnId: "turn-1",
      state: "active",
      action: "retry-turn",
    });
  });

  it("projects the same public failure fields from live SSE and replay terminals", () => {
    const completion = {
      status: "failed" as const,
      error: "STUDIO_RUN_FAILED",
      summary: "The AI service connection ended before the task finished.",
      diagnosticId: "deadbeef",
      code: "MODEL_PROVIDER_UNAVAILABLE",
      stage: "planning",
      durationMs: 15_200,
    };
    const live = projectStudioTerminalHistory([{ role: "user", content: "Add ETH", turnId: "turn-1" }], { turnId: "turn-1", completion });
    const replay = projectStudioTerminalHistory([{ role: "user", content: "Add ETH", turnId: "turn-1" }], { turnId: "turn-1", completion });

    expect(live[1]?.problem).toEqual(replay[1]?.problem);
    expect(live[1]?.problem).toMatchObject({
      diagnosticId: "deadbeef",
      code: "MODEL_PROVIDER_UNAVAILABLE",
      message: "The AI service connection ended before the task finished.",
    });
    expect(live[1]?.thinkingDurationMs).toBe(15_200);
  });

  it("uses the SSE event id to deduplicate id-less tool replay", () => {
    const activityId = resolveStudioToolActivityId({ eventId: 7, localSequence: 1 });
    const first = projectStudioToolCall({ role: "assistant", content: "", turnId: "turn-1" }, { name: "Read", state: "running" }, { activityId });
    const replay = projectStudioToolCall(first, { name: "Read", state: "running" }, { activityId });

    expect(activityId).toBe("tool:event-7");
    expect(replay.activityEvents?.filter((event) => event.id === activityId)).toHaveLength(1);
  });

  it("keeps an id-less tool result structurally stable across replay", () => {
    const running = projectStudioToolCall(
      { role: "assistant", content: "", turnId: "turn-1" },
      { name: "Read", state: "running" },
      { activityId: resolveStudioToolActivityId({ eventId: 7, localSequence: 1 }) }
    );
    const resultActivityId = resolveStudioToolActivityId({ eventId: 8, localSequence: 2 });
    const completed = projectStudioToolCall(running, { name: "Read", state: "done", meta: { text: "done" } }, { activityId: resultActivityId });
    const replayed = projectStudioToolCall(completed, { name: "Read", state: "done", meta: { text: "done" } }, { activityId: resultActivityId });

    expect(replayed).toEqual(completed);
  });
});
