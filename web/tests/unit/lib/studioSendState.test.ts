import { describe, expect, it } from "vitest";

import {
  appendAcceptedStudioUserMessage,
  restoreStudioPendingInteraction,
  presentStudioQuestions,
  isStudioComposerBusy,
  resolveStudioTurnStatus,
  shouldAppendStudioAgentTurnMessage,
  shouldRenderStudioAgentActivity,
} from "@/lib/studioSendState";
import type { ChatMessage } from "@/lib/types";

it("replaces a revised plan with editable clarification on arrival and reload", () => {
  const message: ChatMessage = {
    role: "assistant", content: "", agent: { key: "lead", role: "Lead", name: "Mike", initial: "M", color: "#333" },
    planDraft: { status: "awaiting_approval", requestId: "old", summary: "Draft" },
    questions: [{ id: "old", type: "text", q: "Old?" }], answers: { old: "Old answer" },
  };
  const questions = [{ id: "layout", q: "Layout?", type: "text" as const }];
  const next = presentStudioQuestions(message, questions);
  expect(next.planDraft).toBeUndefined();
  expect(next.answers).toBeUndefined();
  expect(next.questions).toEqual(questions);
  expect(restoreStudioPendingInteraction([message], { agentKey: "lead", requestId: "new", questions })).toEqual([next]);
  expect(presentStudioQuestions({ ...next, answers: { layout: "Cards" } }, questions).answers?.layout).toBe("Cards");
});

describe("appendAcceptedStudioUserMessage", () => {
  it("adds the user turn only after the request has been accepted", () => {
    const history: ChatMessage[] = [{ role: "assistant", content: "The previous turn is complete" }];

    expect(appendAcceptedStudioUserMessage(history, "  修复导航栏  ")).toEqual([...history, { role: "user", content: "修复导航栏" }]);
  });

  it("does not duplicate the same accepted user turn", () => {
    const history: ChatMessage[] = [{ role: "user", content: "修复导航栏" }];

    expect(appendAcceptedStudioUserMessage(history, "修复导航栏")).toBe(history);
  });

  it("keeps an early SSE owner after the accepted user message", () => {
    const earlyOwner: ChatMessage = {
      role: "assistant",
      content: "Updating the page",
      turnId: "turn-2",
      activityEvents: [{ id: "edit", kind: "tool", name: "Edit", state: "running" }],
    };
    const history: ChatMessage[] = [{ role: "assistant", content: "The previous turn is complete", turnId: "turn-1" }, earlyOwner];

    expect(appendAcceptedStudioUserMessage(history, "新增 ETH 价格", "turn-2")).toEqual([
      history[0],
      { role: "user", content: "新增 ETH 价格", turnId: "turn-2" },
      earlyOwner,
    ]);
  });

  it("allows the same text to start a distinct accepted turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "继续", turnId: "turn-1" },
      { role: "assistant", content: "Complete", turnId: "turn-1", turnStatus: "completed" },
    ];

    expect(appendAcceptedStudioUserMessage(history, "继续", "turn-2")).toEqual([...history, { role: "user", content: "继续", turnId: "turn-2" }]);
  });

  it("stamps a turnId onto the last unstamped matching user message instead of duplicating it", () => {
    const history: ChatMessage[] = [{ role: "user", content: "把页面主标题改成 Hello" }];

    expect(appendAcceptedStudioUserMessage(history, "把页面主标题改成 Hello", "turn-hello")).toEqual([
      { role: "user", content: "把页面主标题改成 Hello", turnId: "turn-hello" },
    ]);
  });

  it("appends a new bubble when the previous matching prompt already belongs to a finished turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "新增SOL数据", turnId: "turn-1" },
      { role: "assistant", content: "Complete", turnId: "turn-1", turnStatus: "completed" },
    ];

    expect(appendAcceptedStudioUserMessage(history, "新增SOL数据")).toEqual([...history, { role: "user", content: "新增SOL数据" }]);
  });
});

describe("shouldAppendStudioAgentTurnMessage", () => {
  const completedTurn: ChatMessage = {
    role: "assistant",
    content: "The previous turn is complete",
    turnId: "t_old",
    agent: { key: "impl", name: "Atoms", role: "", initial: "X", color: "#0bf0a6" },
  };

  it("creates a separate assistant message for a newer replayed turn", () => {
    expect(shouldAppendStudioAgentTurnMessage([completedTurn], "impl", "t_new", true)).toBe(true);
  });

  it("deduplicates replay frames from the same turn", () => {
    expect(shouldAppendStudioAgentTurnMessage([completedTurn], "impl", "t_old", true)).toBe(false);
  });

  it("keeps the team leader and engineer as separate speakers in one turn", () => {
    const history = [
      { role: "assistant" as const, content: "", turnId: "t_build", agent: { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#000" } },
    ];

    expect(shouldAppendStudioAgentTurnMessage(history, "designer", "t_build", false)).toBe(false);
    expect(shouldAppendStudioAgentTurnMessage(history, "planner", "t_build", false)).toBe(false);
    expect(shouldAppendStudioAgentTurnMessage(history, "lead", "t_build", false)).toBe(false);
    expect(shouldAppendStudioAgentTurnMessage(history, "impl", "t_build", false)).toBe(true);
  });

  it("keeps the legacy replay fallback for events saved before turn ids existed", () => {
    expect(shouldAppendStudioAgentTurnMessage([completedTurn], "impl", undefined, true)).toBe(false);
  });
});

describe("shouldRenderStudioAgentActivity", () => {
  it("shows the team leader and engineer, and hides internal orchestration", () => {
    expect(shouldRenderStudioAgentActivity("planner")).toBe(false);
    expect(shouldRenderStudioAgentActivity("designer")).toBe(false);
    expect(shouldRenderStudioAgentActivity("eng")).toBe(false);
    expect(shouldRenderStudioAgentActivity("lead")).toBe(true);
    expect(shouldRenderStudioAgentActivity("impl")).toBe(true);
  });
});

describe("isStudioComposerBusy", () => {
  it("stays busy between POST acceptance and the first live SSE frame", () => {
    expect(isStudioComposerBusy({ loading: false, postInFlight: false, isResumingLiveRun: false, followBuildStream: true })).toBe(true);
  });

  it("becomes editable only after the task stream is terminal", () => {
    expect(isStudioComposerBusy({ loading: false, postInFlight: false, isResumingLiveRun: false, followBuildStream: false })).toBe(false);
  });

  it("keeps input disabled while cancellation is waiting for producer cleanup", () => {
    expect(isStudioComposerBusy({ loading: false, postInFlight: false, isResumingLiveRun: false, followBuildStream: false, cancellationPending: true })).toBe(
      true
    );
  });

  it("does not occupy the composer while persist is running in the background", () => {
    expect(
      isStudioComposerBusy({
        loading: true,
        postInFlight: false,
        isResumingLiveRun: false,
        followBuildStream: true,
        backgroundPersist: true,
      })
    ).toBe(false);
  });
});

describe("resolveStudioTurnStatus", () => {
  it("does not resurrect the stream when an old active status arrives after Stop", () => {
    expect(
      resolveStudioTurnStatus({
        activeTurn: true,
        activeTurnId: "turn-1",
        cancelling: false,
        cancellingTurnId: null,
        cancellationPending: true,
        cancellationTurnId: "turn-1",
      })
    ).toEqual({
      followBuildStream: false,
      cancellationPending: true,
    });
  });

  it("adopts server-side cancelling state after a refresh", () => {
    expect(
      resolveStudioTurnStatus({
        activeTurn: true,
        activeTurnId: "turn-1",
        cancelling: true,
        cancellingTurnId: "turn-1",
        cancellationPending: false,
        cancellationTurnId: null,
      })
    ).toEqual({
      followBuildStream: false,
      cancellationPending: true,
    });
  });

  it("releases the composer only after the producer clears the active turn", () => {
    expect(
      resolveStudioTurnStatus({
        activeTurn: false,
        activeTurnId: null,
        cancelling: false,
        cancellingTurnId: null,
        cancellationPending: true,
        cancellationTurnId: "turn-1",
      })
    ).toEqual({
      followBuildStream: false,
      cancellationPending: false,
    });
  });

  it("does not let a stale local cancellation fence a newer active turn", () => {
    expect(
      resolveStudioTurnStatus({
        activeTurn: true,
        activeTurnId: "turn-2",
        cancelling: false,
        cancellingTurnId: null,
        cancellationPending: true,
        cancellationTurnId: "turn-1",
      })
    ).toEqual({
      followBuildStream: true,
      cancellationPending: false,
    });
  });

  it("ignores a cancellation envelope that belongs to another turn", () => {
    expect(
      resolveStudioTurnStatus({
        activeTurn: true,
        activeTurnId: "turn-2",
        cancelling: true,
        cancellingTurnId: "turn-1",
        cancellationPending: false,
        cancellationTurnId: null,
      })
    ).toEqual({
      followBuildStream: true,
      cancellationPending: false,
    });
  });
});
