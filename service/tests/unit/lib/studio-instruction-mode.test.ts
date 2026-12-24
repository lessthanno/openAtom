import { describe, expect, it } from "vitest";

import { isReadOnlyStudioInstruction } from "@/lib/studio-instruction-mode";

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
