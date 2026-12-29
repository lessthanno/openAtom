// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatResult, compactStudioFailureReason } from "@/components/chat/ChatResult";
import { StudioLiveTail } from "@/components/chat/messages/run-activity";
import { projectStudioTerminalProblem } from "@/lib/studioTurnProjection";
import type { ChatMessage } from "@/lib/types";

const agent = { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#222" };
const user = (content: string): ChatMessage => ({ role: "user", content });
const assistant = (fields: Partial<ChatMessage>): ChatMessage => ({ role: "assistant", content: "", agent, ...fields });
const file = { action: "Edited", path: "frontend/src/App.vue", additions: 2, deletions: 1 };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(history: ChatMessage[], props: Partial<ComponentProps<typeof ChatResult>> = {}) {
  act(() => root.render(<ChatResult history={history} loading={false} error={null} {...props} />));
}
function click(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label);
  expect(button?.disabled, label).toBe(false);
  act(() => button!.click());
}
function type(value: string) {
  act(() => {
    const field = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("resolves each request independently, including neutral follow-ups, while preserving code, dates and history", () => {
  const completed = assistant({
    turnStartedAt: Date.UTC(2026, 11, 29, 8), turnStatus: "completed", files: [file],
    activityEvents: [
      { kind: "tool", id: "first", name: "Read", state: "done", meta: { path: file.path } },
      { kind: "progress", id: "done", progressId: "check", stage: "verification-passed", state: "completed" },
    ],
    thinkingDurationMs: 61_000,
  });
  const history = [
    user("用 Vue 3 做英文版任务清单"), completed,
    user("2"), assistant({ turnStatus: "cancelled", content: "This read-only check was stopped. The full activity history is preserved." }),
    user("Change the title to “任务”"), completed,
    user("再加个按钮"), assistant({ turnStatus: "completed", content: "已保留 `const label = 'Save'`。" }),
  ];
  const original = structuredClone(history);
  const open = vi.fn();
  render(history, { onOpenCode: open, onEditUserMessage: vi.fn() });
  const turns = host.querySelectorAll<HTMLElement>(".x-studio-turn");
  expect(Array.from(turns, (turn) => turn.lang)).toEqual(["zh", "zh", "en", "zh"]);
  expect(host.querySelectorAll(".oa-day")).toHaveLength(1);
  expect(turns[0].textContent).toContain("团队负责人");
  expect(turns[0].textContent).toContain("已修改 1 个文件");
  expect(turns[0].textContent).toContain("1 分 1 秒");
  expect(turns[0].querySelector('[aria-label="新增 2 行，删除 1 行"]')).not.toBeNull();
  expect(turns[1].textContent).toContain("本轮只读检查已停止");
  expect(turns[2].textContent).toContain("Edited 1 file");
  expect(turns[2].textContent).toContain("Team lead");
  expect(turns[3].textContent).toContain("const label = 'Save'");
  act(() => turns[0].querySelector<HTMLButtonElement>(".x-studio-run-summary")!.click());
  expect(turns[0].textContent).toContain("应用检查已通过");
  expect(turns[0].textContent).toContain("读取文件");
  expect(turns[0].textContent).not.toMatch(/Edited|Processed|App checks|Team lead|Review the/);
  act(() => turns[0].querySelector<HTMLButtonElement>(".x-edited-files-row")!.click());
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: file.path, live: false }));
  click("编辑消息");
  expect(host.querySelector('[aria-label="编辑需求"]')).not.toBeNull();
  click("取消");
  expect(history).toEqual(original);
});

it("localizes questions, stored answers, plan controls and revisions without changing the submitted options", () => {
  const onSubmitAnswers = vi.fn();
  const scope = "完整版： 支持筛选和编辑";
  const automatic = "由 AI 自动选择";
  const questions: ChatMessage["questions"] = [
    { id: "scope", type: "choice", q: "需要哪些功能？", options: [scope] },
    { id: "style", type: "choice", q: "喜欢哪种风格？", options: ["深色", automatic, "浅色"] },
    { id: "audience", type: "text", q: "谁来用？" },
  ];
  const request = user("帮我做个任务清单");
  render([request, assistant({ questions })], { onSubmitAnswers });
  expect(host.textContent).toContain("跳过");
  expect(host.textContent).toContain("单选");
  act(() => host.querySelector("input")!.click());
  click("下一步");
  expect(host.querySelectorAll("input")).toHaveLength(3);
  expect(host.querySelector<HTMLInputElement>('[aria-label="让 AI 选择"]')?.checked).toBe(true);
  click("下一步");
  type("日常使用");
  click("上一步");
  click("下一步");
  click("提交");
  const answers = { scope, style: automatic, audience: "日常使用" };
  expect(onSubmitAnswers).toHaveBeenCalledExactlyOnceWith("lead", answers);
  const planDraft = { status: "awaiting_approval", requestId: "draft", summary: "增加筛选和编辑，按钮文字为 Save。" } as const;
  render([request, assistant({ questions, answers, planDraft })], { onSubmitAnswers });
  expect(host.textContent).toContain("已回答");
  expect(host.querySelector('[aria-label="计划详情"]')?.textContent).toContain("Save");
  click("修改计划");
  type("  增加搜索  ");
  click("提交修改");
  expect(onSubmitAnswers).toHaveBeenLastCalledWith("lead", { __plan_action: "revise", __plan_feedback: "增加搜索" }, "draft");
  click("取消");
  click("批准并开始");
  expect(onSubmitAnswers).toHaveBeenLastCalledWith("lead", { __plan_action: "approve" }, "draft");
  render([request, assistant({ questions, answers, planDraft: { ...planDraft, status: "approved" } }), user("Add a search box"), assistant({ content: "Done." })]);
  click("需求确认");
  click("下一步");
  expect(host.querySelector<HTMLInputElement>('[aria-label="让 AI 选择"]')?.disabled).toBe(true);
  expect(host.textContent).toContain("已批准");
  expect(host.textContent).not.toMatch(/Questions|Answered|Plan|Submit|Approved|Let AI choose|Design style/);
});

it("uses a Chinese automatic theme fallback and displays an archived English fallback as the same selected choice", () => {
  const onSubmitAnswers = vi.fn();
  const request = user("做个网站");
  const questions: ChatMessage["questions"] = [{ id: "style", type: "text", q: "要什么风格？" }];
  render([request, assistant({ questions })], { onSubmitAnswers });
  expect(host.textContent).not.toMatch(/Minimal|Editorial|Botanical/);
  click("提交");
  expect(onSubmitAnswers).toHaveBeenCalledWith("lead", { style: "让 AI 选择视觉风格" });
  render([request, assistant({ questions, answers: { style: "Let AI choose the visual style" } })]);
  click("需求确认");
  expect(host.querySelector<HTMLInputElement>('[aria-label="让 AI 选择"]')?.checked).toBe(true);
  expect(host.textContent).not.toContain("Let AI");
});

it("keeps the live action, duration and reconnect in the active turn's language", () => {
  vi.useFakeTimers();
  const message = assistant({ activityEvents: [
    { kind: "progress", id: "check", progressId: "check", stage: "verification-running", state: "running" },
  ] });
  const startedAt = Date.now() - 3000;
  act(() => root.render(<StudioLiveTail message={message} responseLanguage="zh" startedAt={startedAt} />));
  expect(host.textContent).toBe("正在检查应用…3 秒");
  act(() => root.render(<StudioLiveTail message={message} responseLanguage="zh" phase="Reconnecting to build…" startedAt={startedAt} />));
  expect(host.textContent).toBe("正在重新连接…3 秒");
  act(() => root.render(<StudioLiveTail message={message} responseLanguage="en" startedAt={startedAt} />));
  expect(host.textContent).toBe("Checking the app…3s");
});

it("shows Chinese terminal details and preserves the public diagnostic ID and the original retry callback", () => {
  const onRetry = vi.fn();
  const problem = projectStudioTerminalProblem("expected text was not visible after interaction", undefined, "zh", { diagnosticId: "id-1" });
  const request = user("增加筛选");
  render([request, assistant({ turnStatus: "failed", problem })], { onRetry });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("浏览器验证未通过");
  click("详情");
  expect(host.querySelector("dialog")!.open).toBe(true);
  expect(host.textContent).toContain("没有出现预期文字");
  expect(host.textContent).toContain("诊断编号 id-1");
  click("关闭详情");
  click("重试");
  expect(onRetry).toHaveBeenCalledTimes(1);
  render([request, assistant({ turnStatus: "failed", problem: { ...problem, message: "Authorization: Bearer private" } })]);
  expect(host.innerHTML).not.toContain("private");
  expect(host.textContent).not.toMatch(/Details|Retry|Failed|Diagnostic ID/);
  expect(compactStudioFailureReason("The AI service connection ended before the task finished.", "zh")).toContain("AI 服务连接中断");
});

it("uses the provisional request before acceptance and keeps top-level errors sanitized in both languages", () => {
  const history = [user("Add filters"), assistant({ content: "Done." })];
  render(history, { loading: true, pendingUserContent: "改成列表" });
  expect(host.querySelector<HTMLElement>(".x-studio-turn:last-child")?.lang).toBe("zh");
  render(history, { pendingUserContent: "改成列表", error: "Failed to fetch", onRetry: vi.fn() });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("检查网络后重试");
  render([user("增加筛选")], { error: "GET /api/private 500 failed", onRetry: vi.fn() });
  expect(host.textContent).toContain("暂时无法完成");
  expect(host.innerHTML).not.toContain("private");
  render(history, { error: "GET /api/private 500 failed", onRetry: vi.fn() });
  expect(host.textContent).toContain("Could not complete this action");
  expect(host.textContent).toContain("Retry");
});
