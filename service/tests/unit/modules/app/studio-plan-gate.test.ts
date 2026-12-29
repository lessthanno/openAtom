import { describe, expect, it, vi } from "vitest";
import {
  extractJsonObject,
  fallbackStudioPlanQuestions,
  parseStudioPlanDraftText,
  parseStudioPlanQuestions,
  runStudioPlanGate,
  STUDIO_PLAN_SKIP_KEY,
} from "@/modules/app/studio-plan-gate";
import type { AppRuntimeEnv } from "@/lib/app-runtime";

const env = {
  ANTHROPIC_AUTH_TOKEN: "test",
  ANTHROPIC_BASE_URL: "https://example.test",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "test-model",
} as AppRuntimeEnv;

describe("studio plan gate", () => {
  it("parses fenced planner JSON and falls back when questions are incomplete", () => {
    expect(extractJsonObject('```json\n{"intro":"Confirm first","questions":[]}\n```')).toEqual({ intro: "Confirm first", questions: [] });
    const fallback = fallbackStudioPlanQuestions("做一个待办", "Chinese");
    expect(parseStudioPlanQuestions({ intro: "x", questions: [{ id: "a", q: "only one", type: "text" }] }, fallback).questions).toHaveLength(3);
    expect(parseStudioPlanDraftText("Build a todo app that can add tasks, and ship a previewable first version.", { summary: "fallback", brief: "fallback" }).summary).toContain(
      "todo app"
    );
  });

  it("skips clarification, waits for approval, and returns the approved brief", async () => {
    const events: Array<Record<string, unknown>> = [];
    const waits: string[] = [];
    const generate = vi
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          intro: "先确认一下功能范围。",
          questions: [
            { id: "scope", q: "第一版做到什么程度？", type: "choice", options: ["基础版", "标准版"] },
            { id: "audience", q: "给谁使用？", type: "text" },
          ],
        })
      )
      .mockResolvedValueOnce(JSON.stringify({ summary: "制作日常待办应用。", brief: "支持新增待办和勾选完成。" }));

    const result = await runStudioPlanGate({
      message: "做一个待办",
      language: "Chinese",
      env,
      generate,
      createRequestId: (() => {
        let count = 0;
        return () => `req_${++count}`;
      })(),
      emit: {
        agentEnter: (agent, mission) => events.push({ type: "agent_enter", agent, mission }),
        agentSpeak: (agentKey, content) => events.push({ type: "agent_speak", agentKey, content }),
        agentQuestion: (agentKey, questions, requestId) => events.push({ type: "agent_question", agentKey, questions, requestId }),
        agentDone: (agentKey, summary) => events.push({ type: "agent_done", agentKey, summary }),
        raw: (event) => events.push(event),
      },
      waitForAnswers: async (requestId): Promise<Record<string, string>> => {
        waits.push(requestId);
        if (requestId === "req_1") return { [STUDIO_PLAN_SKIP_KEY]: "true" };
        return { __plan_action: "approve" };
      },
    });

    expect(generate.mock.calls[1][0].system).toContain("Hono API with server-side PGlite");
    expect(generate.mock.calls[1][0].system).toContain("never browser storage or IndexedDB");
    expect(generate.mock.calls[1][0].system).toContain("single-player game");
    expect(generate.mock.calls[1][0].system).toContain("per-user storage on the server");
    expect(waits).toEqual(["req_1", "req_2"]);
    expect(result.skipped).toBe(true);
    expect(result.brief).toContain("新增待办");
    expect(result.answers).toEqual({ scope: "基础版", audience: "使用默认设置" });
    expect(result.clarifications).toContain("已跳过问卷");
    expect(events.some((event) => event.type === "agent_question")).toBe(true);
    expect(events.some((event) => event.type === "plan" && (event.plan as { status?: string }).status === "awaiting_approval")).toBe(true);
    expect(events.some((event) => event.type === "agent_speak" && String(event.content).includes("@Alex"))).toBe(true);
    expect(events.some((event) => event.type === "agent_speak" && String(event.content).includes("新增待办"))).toBe(false);
  });
});

describe("retry after interrupted clarification", () => {
  function retryInput() {
    const emit = { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn(), agentDone: vi.fn(), raw: vi.fn() };
    return {
      message: "Build a log", language: "English" as const, env, emit,
      planningRetry: { skipped: false, pairs: [{ question: "Who is it for?", answer: "Choir directors" }] },
      generate: vi.fn().mockResolvedValue(JSON.stringify({ summary: "Build a choir log.", brief: "Track rehearsals." })),
      createRequestId: () => "new-plan",
    };
  }

  it("reuses the answers and requires a fresh plan decision before handoff", async () => {
    const input = retryInput();
    const waitForAnswers = vi.fn(async (id: string) => {
      expect(id).toBe("new-plan");
      expect(input.emit.raw).toHaveBeenCalledWith(expect.objectContaining({ plan: expect.objectContaining({ status: "awaiting_approval" }) }));
      expect(input.emit.agentDone).not.toHaveBeenCalled();
      return { __plan_action: "approve" };
    });
    await runStudioPlanGate({ ...input, waitForAnswers });
    expect(input.generate.mock.calls[0][0].user).toContain("Who is it for? Choir directors");
    expect(input.emit.agentQuestion).not.toHaveBeenCalled();
    expect(waitForAnswers).toHaveBeenCalledTimes(1);
    expect(input.emit.agentDone).toHaveBeenCalledTimes(1);
  });

  it.each(["", "revise"])("never treats %j as approval", async (action) => {
    const input = retryInput();
    await expect(runStudioPlanGate({ ...input, waitForAnswers: async () => ({ __plan_action: action }) })).rejects.toThrow(/approv/);
    expect(input.emit.agentDone).not.toHaveBeenCalled();
  });
});

describe("explicit clarification topics", () => {
  const request = "Before coding, ask me to pick a layout and a short subtitle using interactive Questions, then show a plan for approval.";
  const fallback = fallbackStudioPlanQuestions(request, "English");
  const layout = { id: "layout", q: "Which layout should I use?", type: "choice", options: ["Grid", "Timeline"] };
  const subtitle = { id: "subtitle", q: "What subtitle should I use?", type: "text" };

  it("keeps the requested inputs even if the model returns unrelated questions", () => {
    const generic = fallbackStudioPlanQuestions("Build a tracker", "English");
    const result = parseStudioPlanQuestions(generic, fallback);
    expect(result.questions.map(q => [q.id, q.type])).toEqual([["layout", "choice"], ["subtitle", "text"]]);
    expect(result.intro).not.toMatch(/audience/);
  });

  it("keeps usable model options when repairing a missing text field", () => {
    const result = parseStudioPlanQuestions({ questions: [layout, { ...subtitle, type: "choice", options: ["x", "y"] }] }, fallback);
    expect(result.questions[0].options).toEqual(layout.options);
    expect(result.questions[1].type).toBe("text");
  });

  it("does not replace valid custom questions or infer requests from app content", () => {
    const valid = { intro: "A quick check", questions: [layout, subtitle] };
    expect(parseStudioPlanQuestions(valid, fallback)).toEqual(valid);
    for (const message of ["Make a responsive layout with a subtitle. Ask me about storage.", "Don't ask me to pick a layout or subtitle."]) {
      expect(fallbackStudioPlanQuestions(message, "English").questions[0].id).toBe("scope");
    }
    const three = fallbackStudioPlanQuestions("Ask me to choose a layout, design theme and exact subtitle.", "English");
    expect(three.questions.map(q => q.id)).toEqual(["layout", "style", "subtitle"]);
    const themed = parseStudioPlanQuestions({ questions: [{ ...layout, q: "Which layout style?" }, subtitle] }, three);
    expect(themed.questions[1]).toEqual(three.questions[1]);
  });

  it("separates later instructions from topics open for clarification", () => {
    for (const ending of [", do not code until I approve.", ", then use a dark theme."]) {
      const result = fallbackStudioPlanQuestions("Ask me to pick a layout and subtitle" + ending, "English");
      expect(result.questions.map(q => q.id)).toEqual(["layout", "subtitle"]);
    }
  });

  it.each(["invalid JSON", "exception"])("collects answers and waits for approval after %s", async (kind) => {
    const generate = vi.fn().mockResolvedValueOnce("unreadable").mockResolvedValueOnce('{"summary":"A short plan"}');
    if (kind === "exception") generate.mockReset().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce('{"summary":"A short plan"}');
    const emit = { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn(), agentDone: vi.fn(), raw: vi.fn() };
    const waits: string[] = [];
    const result = await runStudioPlanGate({ env, message: request, language: "English", generate, emit,
      createRequestId: () => "q" + waits.length,
      waitForAnswers: async id => {
        waits.push(id);
        expect(emit.agentDone).not.toHaveBeenCalled();
        if (id === "q0") return { layout: "Cards", subtitle: "High tide" } as Record<string, string>;
        expect(generate.mock.calls[1][0].user).toContain("High tide");
        expect(generate.mock.calls[1][0].user).toContain("Cards");
        return { __plan_action: "approve" };
      },
    });
    expect(waits).toEqual(["q0", "q1"]);
    expect(result.clarifications).toContain("High tide");
  });
});

it.each([true, false])("plans durable player progress before approval, including fallback %s", async fallback => {
  const events: Array<{plan?: {summary?: string}}> = [];
  const plan = await runStudioPlanGate({
    message: "生成一个可玩的 React 棋盘游戏，支持合并计分和重新开始",
    approvalOnly: true, language: "English", env,
    generate: async () => {
      if (fallback) throw new Error("planner offline");
      return JSON.stringify({ summary: "Make a single-page game, no backend needed." });
    },
    emit: { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentDone: vi.fn(), agentQuestion: vi.fn(), raw: event => events.push({ plan: event.plan as { summary?: string } }) },
    waitForAnswers: async () => ({ __plan_action: "approve" }),
  });
  expect(events.find(e => e.plan)?.plan?.summary).toContain("verify it resumes after reload");
  expect(plan.brief).toContain("separately for each player on the server");
  expect(plan.summary).toContain("complete board, current score and best score");
  expect(plan.summary).not.toContain("no backend");
});
