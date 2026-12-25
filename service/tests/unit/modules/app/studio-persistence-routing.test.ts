import { describe, expect, it } from "vitest";

import { buildStudioImplementationPrompt, buildStudioRepairPrompt, nextStudioImplementationPrompt } from "@/modules/app/studio-implementation-prompts";
import { deliveryManifestRequiresPersistence, requiresStudioPersistence, studioStorageRequirements } from "@/modules/app/studio-persistence-routing";

describe("Studio persistence capability routing", () => {
  it("requires backend data for the production failure's survive-refresh contract", () => {
    expect(
      requiresStudioPersistence({
        userRequest: "Continue building the app.",
        buildSpec: "Users can add, edit, filter, and delete interview notes. Persist records locally so they survive refresh.",
      })
    ).toBe(true);
  });

  it("keeps an existing delivery manifest as graph evidence without treating it as this-turn persistence", () => {
    const manifest = JSON.stringify({
      version: 1,
      persistence: [{ name: "interviews-survive-refresh", write: {}, read: {}, cleanup: {} }],
    });
    expect(deliveryManifestRequiresPersistence(manifest)).toBe(true);
    expect(requiresStudioPersistence({ userRequest: "Change the header color", buildSpec: "", deliveryManifestText: manifest })).toBe(false);
    expect(
      requiresStudioPersistence({
        userRequest: "加一个黄金的价格吧",
        buildSpec: "",
        deliveryManifestText: manifest,
      })
    ).toBe(false);
  });

  it("does not select backend data for explicit stateless requests or invalid manifests", () => {
    expect(requiresStudioPersistence({ userRequest: "Build a static landing page without a database", buildSpec: "", deliveryManifestText: "{" })).toBe(false);
  });

  it("keeps an explicitly client-side app client-side when a reconstructed spec mentions the generic delivery contract", () => {
    expect(
      requiresStudioPersistence({
        userRequest: "Add a celebration banner and preserve the existing behavior.",
        buildSpec:
          "Original request: Keep all state client-side. For interactive, persistence, or download behavior, read the workspace delivery-evidence contract.",
        deliveryManifestText: JSON.stringify({ version: 1, interactions: [{ name: "complete-habit" }] }),
      })
    ).toBe(false);
  });

  it("keeps declared storage in scope when a layout repair does not mention it", () => {
    expect(deliveryManifestRequiresPersistence(JSON.stringify({ version: 1, persistence: [{ name: "save" }] }))).toBe(true);
    expect(deliveryManifestRequiresPersistence(JSON.stringify({ version: 1, persistence: [] }))).toBe(false);
  });
});

describe("user-authored records", () => {
  it.each([
    "做一个家庭记账本",
    "新增一笔支出，首页显示历史明细",
    "给这个应用添加记录",
    "做个待办清单，添加任务、勾选完成、删除任务",
    "做个习惯打卡应用",
    "Build an expense tracker that lets me log purchases and see recent entries",
    "Create a simple personal ledger",
    "Add a notes section where I can create and edit notes",
    "Let users add a new record",
    "Track my daily expenses",
    "Keep my entries after reload",
  ])("requires a backend for %s even if the generated brief says otherwise", userRequest => {
    expect(requiresStudioPersistence({
      userRequest, approvedPlan: "Client-side only. No database.", buildSpec: "No persistence.",
    })).toBe(true);
  });

  it.each([
    "做一个介绍数据库产品的静态官网",
    "Create a static landing page for a database company",
    "Make a mockup of an expense tracker",
    "做一个记账工具的宣传页",
    "把标题改成家庭账本",
    "Change the title to Expense Tracker",
    "给记账本新增筛选按钮",
    "给记账本做一个暗色开关",
    "添加记录按钮旁边的图标",
    "Add a new record button to the toolbar",
    "Add a dark mode toggle",
    "做一个记账本，仅保存在浏览器本地",
    "做个待办工具，不要后端",
    "Build a local-only expense tracker",
    "Create a todo app using localStorage only",
    "Log purchases without a database",
  ])("keeps %s out of the new storage contract", userRequest => {
    expect(requiresStudioPersistence({ userRequest, buildSpec: "" })).toBe(false);
  });

  it("accepts a new record workflow from the approved plan without scanning the prior project", () => {
    expect(requiresStudioPersistence({
      userRequest: "Implement the plan", approvedPlan: "Users can log expenses", buildSpec: "No database.",
    })).toBe(true);
    expect(requiresStudioPersistence({
      userRequest: "做个展示页，不要持久化", approvedPlan: "Add expense records", buildSpec: "Use a database.",
    })).toBe(false);
    expect(requiresStudioPersistence({
      userRequest: "Continue", buildSpec: "For interactive, persistence, or download behavior, read the workspace delivery-evidence contract.",
    })).toBe(false);
  });
});

describe("first build defaults", () => {
  it.each(["做一个涂鸦板", "A personal recipe box", "做一个 2048"])("enables database by default for %s", userRequest => {
    expect(studioStorageRequirements({ firstBuild: true, userRequest, buildSpec: "Single-page, no backend needed." }).database).toBe(true);
  });
  it.each(["A static website", "做个静态官网", "做个涂鸦板，不要保存数据", "Make a landing page"])("does not invent records for %s", userRequest => {
    expect(studioStorageRequirements({ firstBuild: true, userRequest, buildSpec: "" }).database).toBe(false);
  });
  it.each(["生成一个可玩的 React 数字合并游戏，支持方向键、合并计分和重新开始", "做一个 2048", "生成一个可玩的 React 2048 游戏，支持方向键、合并计分和重新开始", "Make a number merging game"])("requires a real saved board on the first turn: %s", userRequest => {
    const storage = studioStorageRequirements({ firstBuild: true, userRequest, buildSpec: "Single page, no backend needed." });
    expect(storage).toEqual({ database: true, restoreAfterReload: true, restoreBoard: true });
    for (const issues of [["No workspace progress"], ["Score missing"]]) {
      expect(nextStudioImplementationPrompt({ issues, userRequest, restoreBoard: storage.restoreBoard })).toContain('"restoreBoard":true');
    }
    expect(buildStudioImplementationPrompt({
      ...storage, persistenceRequired: storage.database, userMessage: userRequest, lastImplSummary: "",
      messageForClaude: userRequest, directPatchMode: false, isBugFixIteration: false, implementationContext: "",
    })).toContain("data-resume-cell");
  });
  it("carries the board proof to later edits without upgrading unrelated games", () => {
    const deliveryManifestText = JSON.stringify({ interactions: [{ restoreBoard: true, restoreAfterReload: true }] });
    expect(studioStorageRequirements({ userRequest: "Change title", buildSpec: "", deliveryManifestText }).restoreBoard).toBe(true);
    for (const userRequest of ["做个2048，不要保存进度", "Make a static page for 2048", "Build local-only 2048", "Make a calculator"]) {
      expect(studioStorageRequirements({ firstBuild: true, userRequest, buildSpec: "" }).restoreBoard).toBeFalsy();
    }
    expect(studioStorageRequirements({ firstBuild: true, userRequest: "Create a landing page for my shop, save orders in a database", buildSpec: "" }).database).toBe(true);
  });
  it("does not treat a short follow-up as an app creation", () => {
    expect(studioStorageRequirements({ firstBuild: false, userRequest: "Change a label", buildSpec: "" }).database).toBe(false);
  });
});

describe("same-device progress", () => {
  it.each([
    "做一个棋盘游戏，刷新后保留当前局面和最高分",
    "游戏刷新后棋盘和分数都没了",
    "Save my progress when I reload",
    "Build a single-player puzzle game. Persist the board and score.",
    "创建一个学习应用，保存答题进度",
    "Make a quiz with ten questions",
  ])("requires server persistence and a real reload check for %s", userRequest => {
    expect(studioStorageRequirements({ userRequest, buildSpec: "Single-page, no backend needed." })).toEqual({ database: true, restoreAfterReload: true });
  });

  it.each(["Build a local-only expense tracker", "做个游戏，不需要数据库", "Build a puzzle game without a backend"])("honors local-only requests for %s", userRequest => {
    expect(studioStorageRequirements({ userRequest, buildSpec: "" })).toEqual({ database: false, restoreAfterReload: true });
  });

  it.each(["做一个静态游戏介绍页面", "Change the game title", "Show a progress bar", "Build a game with no persistence"])(
    "does not force storage for %s", userRequest => {
      expect(studioStorageRequirements({ userRequest, buildSpec: "" })).toEqual({ database: false, restoreAfterReload: false });
    }
  );

  it("keeps saved game progress independent of shared scores", () => {
    expect(studioStorageRequirements({ userRequest: "Make a puzzle game with a shared leaderboard", buildSpec: "" }))
      .toEqual({ database: true, restoreAfterReload: true });
  });

  it("preserves a prior reload check across a small edit without introducing a database", () => {
    const deliveryManifestText = JSON.stringify({ interactions: [{ restoreAfterReload: true }] });
    expect(studioStorageRequirements({ userRequest: "Change the title", buildSpec: "", deliveryManifestText }))
      .toEqual({ database: false, restoreAfterReload: true });
  });
});

describe("storage instructions", () => {
  const promptFor = (userRequest: string, directPatchMode = false, legacyNext = false) => {
    const { database, restoreAfterReload } = studioStorageRequirements({ userRequest, buildSpec: "" });
    return buildStudioImplementationPrompt({
      lastImplSummary: "", messageForClaude: userRequest, userMessage: userRequest, implementationContext: "",
      isBugFixIteration: false, directPatchMode, legacyNext, persistenceRequired: database, restoreAfterReload,
    });
  };

  it("proves changed progress survives reload on new, existing and legacy games", () => {
    const request = "Save my game progress";
    for (const prompt of [promptFor(request), promptFor(request, true), promptFor(request, true, true)]) {
      expect(prompt).toContain("REQUIRED: Preserve user progress");
      expect(prompt).toContain("app-specific localStorage");
      expect(prompt).toContain("board, current score and high score");
      expect(prompt).toContain("before the first save");
      expect(prompt).toContain("New Game preserves the high score");
      expect(prompt).toContain('"restoreAfterReload":true');
      expect(prompt).toContain("without replaying the steps");
      expect(prompt).toContain('"action":"press","selector":"main","value":"ArrowLeft"');
      expect(prompt).toContain("stored token from the database");
      expect(prompt).toContain("PGlite");
    }
    expect(buildStudioRepairPrompt({ issues: ["Progress reset"], userRequest: request })).toContain('"restoreAfterReload":true');
  });

  it("keeps both the target and the storage contract even with long repair diagnostics", () => {
    const prompt = buildStudioRepairPrompt({
      issues: Array(12).fill("Read after refresh failed. " + "detail ".repeat(90)),
      userRequest: "Keep the current save and best score. " + "detail ".repeat(250),
    });
    expect(prompt.length).toBeLessThan(4000);
    expect(prompt).toContain("Keep the current save and best score.");
    expect(prompt).toContain("Read after refresh failed.");
    expect(prompt).toContain("stored {{probeToken}}");
  });

  it("requires PGlite for business records without forcing a local progress probe", () => {
    const prompt = promptFor("做个记账本");
    expect(prompt).toContain("REQUIRED BACKEND-DATA CONTRACT");
    expect(prompt).toContain("real business API routes backed by PGlite");
    expect(prompt).not.toContain("REQUIRED: Preserve user progress");
  });
});
