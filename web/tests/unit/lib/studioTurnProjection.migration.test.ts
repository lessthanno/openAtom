import { describe, expect, it } from "vitest";
import { reconcileStudioTerminalHistory, projectStudioTurnCompletion } from "@/lib/studioTurnProjection";
import type { ChatMessage } from "@/lib/types";

describe("StudioTurnProjection", () => {
  it("does not manufacture a failed planner when the engineer settled the same turn", () => {
    const agent = { name: "Mike", initial: "M", role: "Lead", key: "lead", color: "gray" };
    const lead: ChatMessage = { role: "assistant", content: "Approved", turnId: "t", agent,
      planDraft: { status: "approved", summary: "Plan" }, activityEvents: [{ id: "p", kind: "text", content: "Plan" }] };
    const engineer: ChatMessage = { ...lead, agent: { ...agent, key: "impl" }, turnStatus: "completed" };
    const later: ChatMessage = { role: "user", content: "Add a subtitle" };
    const stale = projectStudioTurnCompletion(lead, { error: "This run ended before the task finished." });
    for (const planner of [lead, stale]) {
      const [fixed, done] = reconcileStudioTerminalHistory([planner, engineer, later]);
      expect(fixed.problem).toBeUndefined();
      expect(fixed.turnStatus).toBeUndefined();
      expect(done.turnStatus).toBe("completed");
    }
    expect(reconcileStudioTerminalHistory([lead, { ...engineer, turnId: "other" }, later])[0].turnStatus).toBe("failed");
  });

  it("keeps handoffs without old plan metadata and retries with distinct ids separate", () => {
    const lead: ChatMessage = { role: "assistant", content: "Plan", turnId: "t",
      agent: { name: "Mike", initial: "M", role: "Lead", key: "lead", color: "gray" },
      activityEvents: [{ id: "p", kind: "text", content: "Plan" }] };
    const engineer: ChatMessage = { ...lead, agent: { ...lead.agent!, key: "impl" }, turnStatus: "completed" };
    const failure: ChatMessage = { role: "assistant", turnId: "retry", content: "database gate failed" };
    const history = reconcileStudioTerminalHistory([lead, engineer, failure, { role: "user", content: "Next" }]);
    expect(history[0].turnStatus).toBeUndefined();
    expect(history[2]).toEqual(failure);
    expect(reconcileStudioTerminalHistory([lead, failure])).toHaveLength(2);
  });

  it("does not treat an earlier, resolved verification failure as terminal", () => {
    const content = "Render verification failed at first, but passed after the fix.";
    expect(reconcileStudioTerminalHistory([{ role: "assistant", turnStatus: "completed", content }])[0].turnStatus).toBe("completed");
  });

  it("preserves a verified snapshot summary on initial delivery and replay", () => {
    const summary = "The requested changes are complete and the page passed render verification.";
    const turn = projectStudioTurnCompletion({ role: "assistant", content: "" }, { status: "completed", summary });
    const history = reconcileStudioTerminalHistory([turn]);
    expect(history[0]).toMatchObject({ turnStatus: "completed", content: summary });
    expect(history[0].problem).toBeUndefined();
    expect(reconcileStudioTerminalHistory(history)).toEqual(history);
  });

  it("still recognizes an explicit legacy render failure", () => {
    const [turn] = reconcileStudioTerminalHistory([{ role: "assistant", turnStatus: "completed", content: "Render verification failed." }]);
    expect(turn.turnStatus).toBe("failed");
  });

  it("reconciles a persisted run plus standalone verification error into one failed turn when source was written", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Build a customer interview repository." },
      {
        role: "assistant",
        content: "Long compatibility process transcript",
        thinkingDurationMs: 659_916,
        files: [{ action: "Edited", path: "app/page.tsx" }],
        activityEvents: [
          { id: "text-1", kind: "text", content: "Good, preview is live. Now let me set up the database layer." },
          { id: "tool-1", kind: "tool", name: "Bash", state: "done" },
        ],
      },
      { role: "assistant", content: "database gate failed" },
    ];

    const reconciled = reconcileStudioTerminalHistory(history);

    expect(reconciled).toHaveLength(2);
    expect(reconciled[1]).toMatchObject({
      role: "assistant",
      contentFinalized: true,
      turnStatus: "failed",
      thinkingDurationMs: 659_916,
    });
    expect(reconciled[1]?.problem).toMatchObject({ action: "retry-turn" });
    expect(JSON.stringify(reconciled[1])).not.toContain("database gate failed");
  });

  it("labels non-verification terminal errors as interruptions without deleting activity", () => {
    const interrupted = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "Working through the requested change",
        activityEvents: [{ id: "text-1", kind: "text", content: "Inspecting files" }],
      },
      { error: "provider connection closed" }
    );

    expect(interrupted.problem).toMatchObject({
      kind: "studio-error",
      code: "STUDIO_TURN_FAILED",
      state: "active",
      action: "retry-turn",
      title: "Build interrupted",
      message:
        "The AI service connection ended before the task finished. Studio preserved the activity it received and any work that was saved. Try again in a moment.",
    });
    expect(interrupted.activityEvents).toHaveLength(1);
  });

  it("migrates persisted verification cards without dropping the SSE timeline", () => {
    const history = reconcileStudioTerminalHistory([
      { role: "user", content: "Build a dashboard" },
      {
        role: "assistant",
        content: "",
        turnStatus: "failed",
        activityEvents: [{ id: "tool-1", kind: "tool", name: "Bash", state: "error" }],
        problem: {
          kind: "studio-error",
          title: "Build failed",
          message: "Atoms couldn't complete and verify this build. Retry this instruction.",
        },
      },
    ]);

    expect(history[1]?.turnStatus).toBe("failed");
    expect(history[1]?.problem).toMatchObject({
      kind: "studio-error",
      title: "Verification found issues",
    });
    expect(history[1]?.activityEvents).toHaveLength(1);
    expect(JSON.stringify(history)).not.toContain("couldn't complete and verify");
    expect(JSON.stringify(history)).not.toContain("Build interrupted");
  });

  it("migrates legacy verification cards that were persisted without a turn status", () => {
    const history = reconcileStudioTerminalHistory([
      { role: "user", content: "Build an agent" },
      {
        role: "assistant",
        content: "",
        thinkingDurationMs: 192_000,
        activityEvents: [
          { id: "text-1", kind: "text", content: "TypeScript is clean. Now run the HTTP checks." },
          { id: "tool-1", kind: "tool", name: "Bash", state: "done" },
        ],
        problem: {
          kind: "studio-error",
          title: "Verification incomplete",
          message: "Your Preview and work are preserved. Review the current Preview, or try again to rerun the automated checks.",
        },
      },
    ]);

    expect(history[1]?.turnStatus).toBe("failed");
    expect(history[1]?.thinkingDurationMs).toBe(192_000);
    expect(history[1]?.problem).toMatchObject({
      kind: "studio-error",
      title: "Verification found issues",
    });
    expect(history[1]?.activityEvents).toHaveLength(2);
    expect(JSON.stringify(history)).not.toContain("Verification incomplete");
  });

  it("drops a redundant standalone completion error after a structured failed turn", () => {
    const structuredFailure = projectStudioTurnCompletion(
      { role: "assistant", content: "", activityEvents: [{ id: "tool-1", kind: "tool", name: "Bash", state: "error" }] },
      { durationMs: 355_000, error: "Studio completion verification failed." }
    );
    const history: ChatMessage[] = [
      { role: "user", content: "Retry the build" },
      structuredFailure,
      { role: "assistant", content: "Studio completion verification failed." },
    ];

    expect(reconcileStudioTerminalHistory(history)).toEqual([{ role: "user", content: "Retry the build" }, structuredFailure]);
  });

  it("seals an abandoned activity turn as failed once a later user prompt exists", () => {
    const history = reconcileStudioTerminalHistory([
      { role: "user", content: "把页面主标题改成 Hello" },
      {
        role: "assistant",
        content: "Updating the title",
        activityEvents: [{ id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } }],
      },
      { role: "user", content: "把 Hello 改成 Hi" },
      {
        role: "assistant",
        content: "Updated to Hi",
        activityEvents: [{ id: "edit-1", kind: "tool", name: "Edit", state: "done", meta: { summary: "app/page.tsx" } }],
      },
    ]);

    expect(history[1]).toMatchObject({ role: "assistant", turnStatus: "failed" });
    expect(history[1]?.problem?.title).toBe("Build interrupted");
    expect(history[3]?.turnStatus).toBeUndefined();
  });

  it("does not paint a finished no-source-change gate as Build interrupted", () => {
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "The main heading is already Hello",
        activityEvents: [{ id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } }],
      },
      {
        status: "failed",
        error: "The implementation produced no current-turn source changes.",
        language: "zh",
        diagnosticId: "7a039d30",
      }
    );

    expect(failed.turnStatus).toBe("failed");
    expect(failed.content).toBe("The main heading is already Hello");
    expect(failed.problem).toMatchObject({
      kind: "studio-error",
      title: "App save did not finish",
      diagnosticId: "7a039d30",
    });
    expect(failed.problem?.message).toMatch(/did not apply the requested source change/);
    expect(JSON.stringify(failed)).not.toContain("Build interrupted");
    expect(JSON.stringify(failed)).not.toContain("Retried");
    expect(failed.activityEvents).toHaveLength(1);
  });

  it("migrates persisted 构建中断 cards that are actually completion gates", () => {
    const history = reconcileStudioTerminalHistory([
      { role: "user", content: "把页面主标题改成 Hello" },
      {
        role: "assistant",
        content: "The main heading is already Hello",
        contentFinalized: true,
        turnStatus: "failed",
        activityEvents: [{ id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } }],
        problem: {
          kind: "studio-error",
          title: "构建中断",
          message: "本轮实现没有应用用户要求的源码修改，因此没有被标记为完成。Studio 已保留完整执行记录和此前成功保存的工作，请重试继续修改。",
          state: "superseded",
          action: "none",
          diagnosticId: "7a039d30",
        },
      },
    ]);

    expect(history[1]).toMatchObject({
      role: "assistant",
      turnStatus: "failed",
      content: "The main heading is already Hello",
      problem: {
        kind: "studio-error",
        title: "App save did not finish",
        diagnosticId: "7a039d30",
      },
    });
    expect(JSON.stringify(history)).not.toContain("构建中断");
    expect(JSON.stringify(history)).not.toContain("Build interrupted");
    expect(JSON.stringify(history)).not.toContain("Retried");
  });

  it("migrates persisted Chinese verification cards that were stored as 构建中断", () => {
    const history = reconcileStudioTerminalHistory([
      { role: "user", content: "给我一个BTC价格走势图" },
      {
        role: "assistant",
        content: "",
        turnStatus: "failed",
        activityEvents: [{ id: "tool-1", kind: "tool", name: "Bash", state: "done" }],
        problem: {
          kind: "studio-error",
          title: "构建中断",
          message: "生成的应用未通过交互与页面渲染验证，因此本轮没有被标记为完成。Studio 已保留完整执行记录和成功保存的工作，请重试以从最新源码继续修复。",
          state: "superseded",
        },
      },
    ]);

    expect(history[1]?.turnStatus).toBe("failed");
    expect(history[1]?.problem).toMatchObject({
      kind: "studio-error",
      title: "Verification found issues",
    });
    expect(JSON.stringify(history)).not.toContain("构建中断");
    expect(JSON.stringify(history)).not.toContain("Build interrupted");
  });

  it("migrates a persisted Completed card whose answer is actually a no-source gate", () => {
    const history = reconcileStudioTerminalHistory([
      { role: "user", content: "加一个 黄金的价格吧" },
      {
        role: "assistant",
        content: "本轮实现没有应用用户要求的源码修改，因此没有被标记为完成。Studio 已保留完整执行记录和此前成功保存的工作，请重试继续修改。",
        contentFinalized: true,
        turnStatus: "completed",
        thinkingDurationMs: 62_000,
        activityEvents: [{ id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } }],
      },
    ]);

    expect(history[1]).toMatchObject({
      role: "assistant",
      turnStatus: "failed",
      content: "",
      problem: {
        kind: "studio-error",
        title: "App save did not finish",
      },
    });
    expect(history[1]?.activityEvents).toHaveLength(1);
    expect(JSON.stringify(history[1])).not.toContain("构建中断");
    expect(JSON.stringify(history[1])).not.toContain("Build interrupted");
  });
});

it("keeps the specific browser failure when hydrating a legacy failed turn", () => {
  const message = "Browser verification failed because the expected item did not appear.";
  const [turn] = reconcileStudioTerminalHistory([{
    role: "assistant", content: "", turnStatus: "failed",
    problem: { kind: "studio-error", title: "Build interrupted", message, diagnosticId: "test-123" },
  }]);
  expect(turn?.problem).toMatchObject({ message, diagnosticId: "test-123" });
});
