import { describe, expect, it } from "vitest";

import { isReadOnlyStudioInstruction, requestsStudioClarification, requestsStudioPlanApproval } from "@/lib/studio-instruction-mode";

describe("isReadOnlyStudioInstruction", () => {
  it.each([
    "只读取当前项目的 package.json，用中文回复，不要修改任何文件。",
    "请检查 package.json，不修改文件。",
    "Read-only: inspect package.json and report the framework.",
    "Inspect package.json without modifying any files.",
  ])("recognizes explicit inspection-only turns: %s", (message) => {
    expect(isReadOnlyStudioInstruction(message)).toBe(true);
  });

  it.each(["把首页背景改成白色", "Fix the mobile layout", "读取 globals.css，然后把主题改成绿色"])("keeps mutation turns in build mode: %s", (message) => {
    expect(isReadOnlyStudioInstruction(message)).toBe(false);
  });
});

describe("explicit plan approval", () => {
  it.each([
    "Please show me a plan for approval before coding. Replace only the subtitle.",
    "Show a plan first, then change the header.",
    "Do not edit files until I approve. Make the button larger.",
    "Wait for my approval before making changes.",
    "先给我一个计划，等我确认后再改副标题",
    "修改前先把方案给我确认，保留现有数据。",
  ])("requires an explicit decision for %s", text => expect(requestsStudioPlanApproval(text)).toBe(true));
  it.each([
    "Replace only the subtitle. Keep all data.",
    "Change the pricing plan label", "Make a meal plan app", "Fix the approval button",
    "只读检查，不要修改文件。", "给旅行计划加一个按钮", "Read-only: show me the plan first.",
  ])("leaves ordinary edits and inspections alone for %s", text => expect(requestsStudioPlanApproval(text)).toBe(false));
});

describe("clarification before planning", () => {
  it.each([
    "Before coding, ask me for a layout and an exact subtitle. Show a plan with my answers and wait for approval.",
    "First show interactive Questions for layout and subtitle, then show the plan for approval.",
    "先出交互 Questions 让我选布局和填写副标题，然后展示计划等批准。",
    "Before coding, ask me to pick a layout and a short subtitle using interactive Questions, then show a plan for approval.",
    "Ask me to pick a layout.",
    "Do not ask for approval, just ask me to pick a layout using interactive Questions.",
    "Start by using interactive Questions.",
    "Ask me three questions first, then give me a plan.",
    "Ask about the layout before you edit.",
    "First ask a few clarifying questions. Wait for my approval.",
    "先问我布局、主题和副标题，然后给我计划，等我确认再改。",
    "修改前请先提三个问题，回答后再给方案。",
  ])("collects requested input for %s", text => expect(requestsStudioClarification(text)).toBe(true));

  it.each([
    "Please show me a plan for approval before coding.",
    "不要展示问卷，只给我计划。",
    "Ask me for approval before editing.",
    "Do not ask me to pick a layout using interactive Questions, just show a plan.",
    "Don't use interactive Questions.",
    "Do not ask me any questions. Show me a plan first.",
    "Build a form to ask visitors for a title.",
    "Change the Ask me anything button.", "先给计划，等我确认后再改。", "不要先问我问题，直接给方案。",
    "Read-only: ask me for the path.",
  ])("does not invent an extra questionnaire for %s", text => expect(requestsStudioClarification(text)).toBe(false));
});
