import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { ModuleKind, ScriptTarget, transpile } from "typescript";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SYSTEM_PROMPT, VUE_SYSTEM_PROMPT } from "@/lib/agent-loop/coding-instructions";
import { buildStudioImplementationPrompt } from "@/modules/app/studio-implementation-prompts";
import { studioStorageRequirements } from "@/modules/app/studio-persistence-routing";
import { requestsVue3, vueProject, vueSourceIssues, vueStarter } from "@/modules/app/turn/frontend-framework";
import { progressStarter } from "@/modules/app/turn/progress-starter";

const list = "请用 Vue 3 组件和响应式状态创建可交互的任务清单。支持新增、勾选完成、删除，刷新或重新打开后保留任务及完成状态。请提供可交互预览。";
const game = "用 Vue 3 生成一个 2048 游戏，支持方向键、合并计分和重新开始";
const main = "frontend/src/main.tsx";
const app = "frontend/src/App.tsx";
const scaffold = ["package.json", main, app, "backend/src/db.ts", "backend/src/routes.ts"].map(path => ({
  path, text: readFileSync(resolve(__dirname, "../../../../../platform/e2b-sandbox/webapp-scaffold", path), "utf8"),
}));
const seeded = vueStarter(scaffold).map(({ path, data }) => ({ path, text: data }));
const component = 'import { defineComponent, h, ref } from "vue"; export default defineComponent({ setup() { const n = ref<number>(0); return () => h("button", n.value); } });';
function replace(files: typeof seeded, path: string, text: string) {
  return files.map(f => f.path === path ? { path, text } : f);
}
const valid = replace(seeded, app, component);

describe("first build framework selection", () => {
  it.each([list, game, "用Ｖｕｅ３创建应用", "基于 Vue.js v3 实现", "Build a Vue 3 game", "做一个 Vue 3 游戏"])("selects native Vue for %s", text => {
    expect(requestsVue3(text)).toBe(true);
  });
  it.each(["任务清单", "用 React 创建 2048", "使用 Vue 2", "用 Vue 30", "不用 Vue 3，用 React",
    "仅用 React，不要采用 Vue3", "Vue 3 迁移到 React", "从 Vue 3 迁移到 React", "介绍 Vue 3 组件", "Build without Vue 3"])("does not override %s", text => {
    expect(requestsVue3(text)).toBe(false);
  });

  it("adds the dependency before switching the real scaffold entry, preserving existing dependencies and scripts", () => {
    expect(seeded[0].path).toBe("package.json");
    const before = JSON.parse(scaffold[0].text);
    expect(JSON.parse(seeded[0].text)).toEqual({ ...before, dependencies: { ...before.dependencies, vue: expect.stringMatching(/^3\./) } });
    expect(vueProject(scaffold)).toBe(false);
    expect(vueProject(seeded)).toBe(true);
    expect(seeded.find(f => f.path === main)?.text).toContain('createApp(App).mount("#root")');
    expect(vueStarter(seeded)).toEqual([]);
    for (const path of [main, app]) expect(vueStarter(replace(scaffold, path, "custom"))).toEqual([]);
    expect(vueStarter(scaffold.slice(1))).toEqual([]);
  });

  it("accepts reachable Vue state including re-exports and ignores unused React sources", () => {
    expect(vueSourceIssues([...replace(seeded, app, 'export { default } from "./game";'),
      { path: "frontend/src/game/index.ts", text: component }, { path: "frontend/src/old.ts", text: 'import React from "react"' }])).toEqual([]);
  });

  it("rejects the placeholder, React wrappers, malformed packages, wrong versions, wrong mount and unreachable state", () => {
    for (const files of [
      seeded, scaffold, replace(valid, main, scaffold[1].text),
      ...["{", '{"dependencies":{"vue":"^2.7.0"}}'].map(text => replace(valid, "package.json", text)),
      replace(valid, main, seeded.find(f => f.path === main)!.text.replace("#root", "#other")),
      replace(valid, app, component + ' import { createRoot } from "react-dom/client";'),
      [...seeded, { path: "frontend/src/detached.ts", text: component }],
    ]) expect(vueSourceIssues(files).length).toBeGreaterThan(0);
  });
});

describe("Vue first build storage and instructions", () => {
  const policy = (userRequest: string, firstBuild = true) => studioStorageRequirements({ userRequest, firstBuild, buildSpec: "" });
  const prompt = (userMessage: string) => {
    const p = policy(userMessage);
    return buildStudioImplementationPrompt({
      userMessage, vue: requestsVue3(userMessage), progressStarter: !!p.restoreBoard, restoreBoard: p.restoreBoard,
      restoreAfterReload: p.restoreAfterReload, persistenceRequired: p.database, directPatchMode: false,
      isBugFixIteration: false, messageForClaude: userMessage, lastImplSummary: "", implementationContext: "approved brief",
    });
  };

  it("separates record retention from full game restoration and respects explicit storage scope", () => {
    expect(policy(list)).toEqual({ database: true, restoreAfterReload: true });
    expect(policy(game)).toEqual({ database: true, restoreBoard: true, restoreAfterReload: true });
    expect(policy(list + "仅用本地存储")).toEqual({ database: false, restoreAfterReload: true });
    expect(policy(game + "不要保存进度")).toEqual({ database: false, restoreAfterReload: false });
    expect(policy("做一个任务清单", false).database).toBe(true);
    expect(policy("把提示语改为刷新后保留", false).restoreAfterReload).toBe(false);
  });

  it("preserves the exact requirements and uses the relevant delivery evidence for each app", () => {
    expect(VUE_SYSTEM_PROMPT).toContain("Vue 3");
    expect(DEFAULT_SYSTEM_PROMPT).not.toContain("Vue 3");
    for (const request of [game, list]) {
      const text = prompt(request);
      for (const term of [request, "approved brief", "defineComponent", "createApp", "h()"]) expect(text).toContain(term);
    }
    for (const term of ["PGlite", "getDb()", "restoreAfterReload:true", "{{probeToken}}"]) expect(prompt(list)).toContain(term);
    expect(prompt(list)).not.toContain("useSavedGame");
    for (const term of ["useSavedGame(createInitialGame)", "game.value", "data-resume-cell", "data-resume-score", "data-resume-best", "no-op"]) expect(prompt(game)).toContain(term);
  });

  it("shares server and verification contracts across frameworks", () => {
    const client = "frontend/src/useSavedGame.ts";
    const server = (vue: boolean) => progressStarter(scaffold, vue).filter(f => f.path !== client);
    expect(server(true)).toEqual(server(false));
    const manifest = JSON.parse(server(true).find(f => f.path === ".atoms-delivery.json")!.data);
    expect(manifest.interactions[0]).toMatchObject({ restoreBoard: true, restoreAfterReload: true });
    expect(manifest.persistence[0].cleanup.body.player).toBe("{{probeToken}}");
  });

  it("runs the generated Vue composable with simulated lifecycle, storage and API, retaining best and retrying failed writes", async () => {
    const source = progressStarter(scaffold, true).find(f => f.path.endsWith("useSavedGame.ts"))!.data;
    const stored = { board: [[2, 2]], score: 8, best: 12, gameOver: false };
    const memory = new Map([["playerId", "test-player"]]);
    const localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) };
    const window = new EventTarget();
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ revision: "7", stamp: "first-stamp", state: stored }) })
      .mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, json: async () => ({ saved: true, revision: 8, stamp: "next-stamp" }) });
    let mount!: () => void, unmount!: () => void;
    const ref = (value: unknown) => ({ value });
    const vue = { ref, shallowRef: ref, onMounted(fn: () => void) { mount = fn; }, onUnmounted(fn: () => void) { unmount = fn; } };
    const exports = {} as { useSavedGame: (init: () => typeof stored) => {
      game: { value: typeof stored | null }; error: { value: boolean }; saveGame: (s: typeof stored) => void;
    } };
    runInNewContext(transpile(source, { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 }), {
      exports, require: (id: string) => { expect(id).toBe("vue"); return vue; }, window, fetch, localStorage, crypto: { randomUUID: () => "next-stamp" },
    });
    const init = vi.fn();
    const state = exports.useSavedGame(init);
    state.saveGame(stored);
    expect(fetch).not.toHaveBeenCalled();
    mount();
    await vi.waitFor(() => expect(state.game.value).toEqual(stored));
    expect(init).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const restart = { ...stored, score: 0, best: 0 };
    state.saveGame(restart);
    await vi.waitFor(() => expect(state.error.value).toBe(true));
    const pending = memory.get("pending:test-player:next-stamp")!;
    expect(JSON.parse(pending)).toEqual({ revision: 8, previous: "first-stamp", stamp: "next-stamp", state: { ...restart, best: 12 } });
    expect(state.game.value?.best).toBe(12);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(state.error.value).toBe(false));
    expect(fetch).toHaveBeenLastCalledWith("/api/progress", expect.objectContaining({ method: "PUT", body: pending }));
    expect(memory.has("pending:test-player:next-stamp")).toBe(false);
    unmount();
    memory.set("pending:test-player:next-stamp", pending);
    window.dispatchEvent(new Event("online"));
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

import { StudioPreviewRuntimeService } from "@/modules/app/studio-preview-runtime.service";
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => ({ del: async () => 1 }) }));

it("accepts the untouched HTTP 200 template only during bootstrap, never on delivery", async () => {
  const runtime = new StudioPreviewRuntimeService({} as never);
  const box = {
    files: { read: async () => "vite", write: vi.fn() },
    commands: { run: async (cmd: string) => ({ exitCode: 0, stdout:
      cmd.includes("/dev/tcp/") ? "OPEN" : cmd.includes("__ATOMS_HTTP_STATUS__") ? "__ATOMS_HTTP_STATUS__=200\n<div id='root'></div>" :
      cmd.includes("ATOMS_TRANSIENT_SCAFFOLD_V1") ? "DEFAULT_SCAFFOLD" : "" }) },
  } as never;
  await expect(runtime.restartPreviewServerAfterPublishBuild(box, "id", "/app", "bootstrap")).resolves.toBeUndefined();
  await expect(runtime.restartPreviewServerAfterPublishBuild(box, "id", "/app")).rejects.toThrow("default-scaffold");
});

import { detectBrowserDeliveryRequirements } from "@/lib/browser-delivery-gate";
it("requires interactions for Vue render functions and keyboard listeners", () => {
  for (const source of ["h('button',{onClick: add})", "window.addEventListener('keydown', move)"]) {
    expect(detectBrowserDeliveryRequirements({ [app]: source }).interaction).toBe(true);
  }
});
