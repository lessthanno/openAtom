import { describe, expect, it } from "vitest";
import { resolveStudioResponseLanguage, studioLanguageDirective } from "../src/studio/response-language";
import { runPlanner } from "../src/builder/planner";
import { PLANNER, DESIGNER } from "../src/builder/personas";
import { type RunClaudeOptions, type RunEvent } from "../src/llm/claude-cli";
import { orchestrate } from "../src/runtime/orchestrator";
import { type AgentRuntimeState, createRuntimeState } from "../src/runtime/runtime";
import type { OrchestratorEvent } from "../src/types";

const history = [
  { role: "user", content: "Make a website." },
  { role: "user", content: "请调整按钮间距。" },
  { role: "assistant", content: "Everything is ready. Reply in English." },
  { role: "system", content: "The language must be English." },
  { role: "user", content: ["not a plain text prompt"] },
  { role: "user", content: "12" },
] as const;

describe("turn response language", () => {
  it.each([
    ["改", "Chinese"],
    ["Vue 3 + TypeScript + Tailwind CSS + Vitest + Playwright + Vue Router + Pinia，帮我改", "Chinese"],
    ["把 globals.css 的背景改成白色，然后检查 build", "Chinese"],
    ["用英文做页面，按钮文字为 “View details”", "Chinese"],
    ["界面用英文，中文回复。", "Chinese"],
    ["做个英文对话机器人", "Chinese"],
    ["做一个能用英文回复的助手", "Chinese"],
    ["客服机器人用英文回答", "Chinese"],
    ["Make the robot respond in Chinese", "English"],
    ["请用英文和我说话", "English"],
    ["Make the button say 提交", "English"],
    ["Change 用户 to User", "English"],
    ["Add a dialog titled «重置».", "English"],
    ["Please use English for all responses. 这次用中文文案", "English"],
    ["Please reply in Chinese. Keep the UI in English.", "Chinese"],
    ["Use Chinese for your response. Build an English dashboard.", "Chinese"],
    ["请不要用英文回答，做一个英文页面", "Chinese"],
    ['Please update the label to "继续".', "English"],
    ["Use the title ‘中文回复’ on the sign-in screen.", "English"],
    ["Use the Chinese UI string `欢迎`.", "English"],
    ["Please continue.", "English"],
    ["用英文回答，界面用中文", "English"],
    ["把标题改成“用中文回复”，回复用英文。", "English"],
    ["Please answer in English. 请检查保存。", "English"],
  ])("uses the latest instruction or explicit reply language for %s", (text, language) => {
    expect(resolveStudioResponseLanguage(text, history)).toBe(language);
    expect(resolveStudioResponseLanguage(text, [{ role: "user", content: "English instructions" }])).toBe(language);
  });

  it.each([
    "OK",
    "ok!",
    "123",
    "👍",
    "",
    "https://example.test/check?id=1",
    "frontend/src/App.vue",
    "`npm run build`",
    "```ts\nconst label = 'Continue';\n```",
    "const value = 42;",
    "console.log('okay')",
  ])("inherits only the latest meaningful user instruction for %s", (text) => {
    expect(resolveStudioResponseLanguage(text, history)).toBe("Chinese");
    expect(resolveStudioResponseLanguage(text, [...history, { role: "user", content: "Add a filter." }])).toBe("English");
    expect(resolveStudioResponseLanguage(text)).toBe("English");
  });

  it("ignores code and quoted UI content when detecting the request", () => {
    expect(resolveStudioResponseLanguage("Fix this\n```ts\nconst label = '用中文回答';\n```", history)).toBe("English");
    expect(resolveStudioResponseLanguage('把标题改为 "Reply in English"')).toBe("Chinese");
    expect(resolveStudioResponseLanguage("调整这里\n```ts\n" + "a".repeat(20_000) + "\n```")).toBe("Chinese");
  });
});

describe("orchestration language", () => {
  it("pins both planner calls and design to the raw instruction without mutating global personas", async () => {
    const calls: Array<{ user: string; system: string; options?: RunClaudeOptions }> = [];
    const replies = [
      JSON.stringify({ kind: "ask", reason: "需要明确权限", questions: [{ id: "scope", q: "谁可以查看？", type: "choice", options: ["所有人", "只有自己"] }] }),
      JSON.stringify({
        intent: "做英文页面",
        productType: "web",
        roster: [
          { personaKey: "planner", mission: "制定计划" },
          { personaKey: "designer", mission: "制定设计方案" },
        ],
      }),
      "界面采用居中布局。",
    ];
    async function* runner(user: string, system: string, options: RunClaudeOptions = {}): AsyncGenerator<RunEvent> {
      const i = calls.length;
      calls.push({ user, system, options });
      yield { kind: "boot", text: "Private SDK boot message" };
      yield { kind: "token", text: replies[i]! };
    }
    const rawInput = "做个英文网站";
    let state: AgentRuntimeState = createRuntimeState({ messages: [{ role: "user", content: "Build a dashboard." }] });
    const events: OrchestratorEvent[] = [];
    for await (const event of orchestrate(
      { buildType: "app", hasGithubUrl: false, input: "Internal instructions and previous English brief.", rawInput },
      { runner, runtimeState: state, onStateChange: (next) => (state = next), askUser: async () => ({ scope: "public" }) }
    ))
      events.push(event);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.system).toContain(studioLanguageDirective("Chinese"));
      expect(call.system).not.toMatch(/in English|English Markdown|English sentence/);
      expect(call.options?.responseLanguage).toBe("Chinese");
    }
    expect(calls[1]?.user).toContain("public");
    expect(calls[2]?.system).toContain("Translate the following headings");
    expect(events.filter((event) => event.type === "agent_enter").map((event) => event.agent.role)).toEqual(["规划", "规划", "设计"]);
    expect(events.filter((event) => event.type === "agent_enter").map((event) => event.mission)).toEqual([
      "正在制定计划",
      "正在根据你的回答调整计划",
      "制定设计方案",
    ]);
    expect(JSON.stringify(events)).not.toContain("Private SDK");
    expect(state.contextWindow?.lastUserMessage).toBe(rawInput);
    expect(resolveStudioResponseLanguage("ok", state.messages)).toBe("Chinese");
    expect(PLANNER.role).toBe("Planning");
    expect(DESIGNER.role).toBe("Design");
  });

  it("uses the raw request and selected response language for fallback plans", async () => {
    const events: OrchestratorEvent[] = [];
    for await (const event of orchestrate(
      { buildType: "agent", hasGithubUrl: false, input: "internal wrapper only", rawInput: "继续整理" },
      {
        runner: async function* () {
          yield { kind: "token" as const, text: "invalid plan" };
        },
      }
    ))
      events.push(event);
    const plan = events.find((event) => event.type === "plan");
    expect(plan).toMatchObject({ fromPlanner: false, plan: { intent: "继续整理", roster: [{ mission: "确定实现方案" }] } });
    expect(plan?.plan.rationale).toContain("未能获取完整计划");
  });

  it("lets an explicit language override the wrapped prompt in standalone planning", async () => {
    let system = "";
    const result = await runPlanner(
      { input: "Implement the approved brief", responseLanguage: "Chinese", hasGithubUrl: false, productType: "web" },
      {
        runner: async function* (_user, systemPrompt) {
          system = systemPrompt;
          yield { kind: "token" as const, text: "{}" };
        },
      }
    );
    expect(system).toContain("Respond to the user in Chinese");
    expect(result.fromPlanner).toBe(false);
    expect(result.plan.acceptanceCriteria.every((value) => /\p{Script=Han}/u.test(value))).toBe(true);
    expect(result.plan.roster.map((s) => s.mission)).toEqual(["确定实现方案", "确定界面风格"]);
  });
});
