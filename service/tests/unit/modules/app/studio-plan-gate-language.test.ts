import { describe, expect, it, vi } from "vitest";
import { fallbackStudioPlanQuestions, parseStudioPlanQuestions, runStudioPlanGate } from "@/modules/app/studio-plan-gate";

const approval = { __plan_action: "approve" };
function setup(language: "English" | "Chinese" = "Chinese") {
  return {
    env: {} as never,
    language,
    message: "使用 Vue 3 实现数字合并游戏，标题是“Night Sky”。",
    firstBuild: true,
    emit: { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn(), agentDone: vi.fn(), raw: vi.fn() },
    generate: vi.fn(),
    waitForAnswers: vi.fn().mockResolvedValue(approval),
  };
}

describe("conversation language in the planning gate", () => {
  it("repairs wrong-language fields without discarding a valid custom scope or making extra requests", async () => {
    const input = setup();
    const scope = { id: "scope", q: "棋盘要哪些功能？", type: "choice", options: ["基础版： 合并计分", "进阶版： 合并计分和撤销"] };
    input.generate
      .mockResolvedValueOnce(
        JSON.stringify({
          intro: "Before we begin",
          questions: [
            scope,
            { id: "style", q: "喜欢哪种风格？", type: "choice", options: ["田园", "Editorial: 复古排版"] },
            { id: "audience", q: "Who will play?", type: "text" },
          ],
        })
      )
      .mockResolvedValueOnce(JSON.stringify({ summary: "Build a game for 数字合并.", brief: "Keep best scores on the server." }));
    const answers = { scope: scope.options[1], style: "让 AI 选择", audience: "普通玩家" };
    input.waitForAnswers.mockResolvedValueOnce(answers);
    const plan = await runStudioPlanGate(input);
    expect(input.generate).toHaveBeenCalledTimes(2);
    for (const [{ system }] of input.generate.mock.calls) {
      expect(system).toContain("Chinese");
      expect(system).not.toMatch(/Write in English|questions in English/);
    }
    const questions = input.emit.agentQuestion.mock.calls[0][1];
    expect(questions[0]).toEqual(scope);
    expect(questions[1].options).toHaveLength(6);
    expect(questions[2].q).toMatch(/谁/);
    expect(JSON.stringify(questions)).not.toMatch(/Editorial|Who will play/);
    expect(input.emit.agentEnter.mock.calls[0][0].role).toBe("团队负责人");
    expect(input.emit.agentEnter.mock.calls[0][1]).toContain("计划");
    for (const [, speech] of input.emit.agentSpeak.mock.calls) {
      expect(speech).toMatch(/\p{Script=Han}/u);
      expect(speech).not.toContain("Before we begin");
    }
    for (const [{ plan: event }] of input.emit.raw.mock.calls) {
      expect(event.summary).toBe(plan.summary);
      for (const member of event.roster) expect(member.mission).toMatch(/\p{Script=Han}/u);
    }
    expect(plan.stackSelection).toMatchObject({ stack: "vue" });
    expect(plan.answers).toEqual(answers);
    for (const copy of [plan.summary, plan.brief]) {
      expect(copy).toContain("Vue 3");
      expect(copy).toContain("Night Sky");
      expect(copy).toContain("合并计分和撤销");
      expect(copy).toContain("完整棋盘、当前分数和最高分");
      expect(copy).not.toMatch(/Build a game|best scores|Required frontend|Keep best/);
    }
  });

  it("keeps Chinese layout, theme and exact subtitle questions in order, including literal user text", async () => {
    const input = setup();
    input.message = "开始前请先问我布局、设计风格和副标题。";
    input.generate
      .mockResolvedValueOnce(
        JSON.stringify({
          intro: "需要确认三个细节。",
          questions: [
            { id: "wording", q: "你希望显示什么副标题？", type: "text" },
            { id: "theme", q: "你想要哪种配色？", type: "choice", options: ["朱红", "墨绿"] },
            { id: "arrangement", q: "你喜欢哪种布局？", type: "choice", options: ["横向滚动", "垂直画廊"] },
          ],
        })
      )
      .mockResolvedValueOnce(JSON.stringify({ summary: "采用墨绿配色和垂直画廊，副标题为“Never Stop Exploring”。", brief: "Use a vertical gallery." }));
    input.waitForAnswers.mockResolvedValueOnce({ layout: "垂直画廊", style: "墨绿", subtitle: "Never Stop Exploring" });
    const plan = await runStudioPlanGate(input);
    expect(input.emit.agentQuestion.mock.calls[0][1]).toMatchObject([
      { id: "layout", options: ["横向滚动", "垂直画廊"] },
      { id: "style", options: ["朱红", "墨绿"] },
      { id: "subtitle", type: "text" },
    ]);
    expect(plan.summary).toContain("采用墨绿配色和垂直画廊");
    expect(plan.brief).toContain("Never Stop Exploring");
    expect(plan.brief).not.toContain("Use a vertical");
  });

  it("keeps technical options unchanged", () => {
    const fallback = fallbackStudioPlanQuestions("做个网站", "Chinese");
    const model = {
      intro: "先确认技术要求。",
      questions: [
        { id: "stack", q: "用什么技术？", type: "choice", options: ["Vue 3", "React 19", "Svelte 5"] },
        { id: "audience", q: "给谁使用？", type: "text" },
      ],
    };
    expect(parseStudioPlanQuestions(model, fallback)).toEqual(model);
  });

  it("uses localized fallback after a failed approval-only revision, preserving every change", async () => {
    const input = setup();
    input.generate.mockResolvedValueOnce(JSON.stringify({ summary: "先确认交互操作。" })).mockRejectedValueOnce(new Error("offline"));
    input.waitForAnswers.mockResolvedValueOnce({ __plan_action: "revise", __plan_feedback: "改用 Svelte 5，保留撤销按钮。" });
    const result = await runStudioPlanGate({ ...input, approvalOnly: true });
    expect(input.emit.agentQuestion).not.toHaveBeenCalled();
    expect(input.waitForAnswers).toHaveBeenCalledTimes(2);
    expect(input.emit.raw.mock.calls.map(([e]) => e.plan.status)).toEqual(["awaiting_approval", "awaiting_approval", "approved"]);
    expect(input.generate.mock.calls[1][0].user).toContain("改用 Svelte 5，保留撤销按钮。");
    expect(input.emit.agentSpeak.mock.calls[0][1]).toContain("修改计划");
    expect(result.summary).toContain("保留撤销按钮");
    expect(result.summary).not.toMatch(/Revision|Apply only|Save the complete/);
    expect(result.stackSelection).toMatchObject({ stack: "svelte" });
  });

  it("reopens only the requested questions, then asks for a fresh approval in Chinese", async () => {
    const input = setup();
    input.generate.mockRejectedValue(new Error("offline"));
    input.waitForAnswers
      .mockResolvedValueOnce({ __plan_action: "revise", __plan_feedback: "请先问我布局和副标题。" })
      .mockResolvedValueOnce({ layout: "卡片网格", subtitle: "星河" });
    const result = await runStudioPlanGate({ ...input, approvalOnly: true });
    expect(input.generate).toHaveBeenCalledTimes(3);
    expect(input.waitForAnswers).toHaveBeenCalledTimes(3);
    expect(input.emit.agentQuestion.mock.calls[0][1]).toMatchObject([
      { id: "layout", q: "你想用哪种布局？" },
      { id: "subtitle", type: "text" },
    ]);
    expect(result.clarifications).toContain("星河");
    expect(result.summary).toContain("卡片网格");
  });

  it("requires confirmation and carries inherited Chinese functionality and technology across recovery", async () => {
    const input = setup();
    const options = ["整理： 使用 Vue 3，编辑标题，清空已完成", "计划版： 包含整理的所有功能，并支持截止日期", "其他： 使用 Angular 20"];
    input.generate.mockResolvedValue(JSON.stringify({ summary: "Build a list", brief: "Use a different stack." }));
    const plan = await runStudioPlanGate({
      ...input,
      message: "制作任务清单，刷新后保留任务。",
      planningRetry: { skipped: false, pairs: [{ question: "需要哪些功能？", answer: options[1], options }] },
    });
    expect(input.generate).toHaveBeenCalledOnce();
    expect(input.emit.agentQuestion).not.toHaveBeenCalled();
    expect(input.waitForAnswers).toHaveBeenCalledOnce();
    expect(plan.taskActions).toEqual({ networkRecovery: true, edit: true, clearCompleted: true });
    expect(plan.stackSelection).toMatchObject({ stack: "vue" });
    for (const copy of [plan.summary, plan.brief]) {
      expect(copy).toContain("编辑任务标题");
      expect(copy).toContain("清空已完成任务前可确认或取消");
      expect(copy).toContain("截止日期");
      expect(copy).not.toMatch(/Angular|Edit a task|clearing all|Included by/);
    }
  });

  it("keeps English conversation output for English requests even with quoted Chinese UI copy", async () => {
    const input = setup("English");
    input.message = 'Build a React app titled "星河".';
    input.generate
      .mockResolvedValueOnce(JSON.stringify(fallbackStudioPlanQuestions("做个应用", "Chinese")))
      .mockResolvedValueOnce(JSON.stringify({ summary: 'Use the exact title "星河" in the header.', brief: "标题放在顶部。" }));
    input.waitForAnswers.mockResolvedValueOnce({ __skip_all: "true" });
    const plan = await runStudioPlanGate(input);
    expect(plan.summary).toContain('Use the exact title "星河"');
    expect(plan.brief).not.toContain("标题放在顶部");
    expect(plan.answers.audience).toBe("Use the default");
    expect(JSON.stringify(input.emit.agentQuestion.mock.calls)).not.toMatch(/\p{Script=Han}/u);
    for (const [{ system }] of input.generate.mock.calls) expect(system).toContain("Write in English");
  });

  it("does not continue after missing answers or approval", async () => {
    const input = setup();
    input.generate.mockRejectedValue(new Error("offline"));
    input.waitForAnswers.mockResolvedValue({});
    await expect(runStudioPlanGate(input)).rejects.toThrow("还有问题没有回答");
    await expect(runStudioPlanGate({ ...input, approvalOnly: true })).rejects.toThrow("计划尚未确认");
    expect(input.emit.agentDone).not.toHaveBeenCalled();
  });
});
