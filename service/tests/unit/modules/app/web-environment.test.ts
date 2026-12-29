import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { webStacks, selectStack, type WebStack } from "@/modules/app/turn/stack-selection";
import { environmentFiles, stackIssues, mountedStack } from "@/modules/app/turn/web-environment";
import { detectBrowserDeliveryRequirements } from "@/lib/browser-delivery-gate";
import { runStudioPlanGate } from "@/modules/app/studio-plan-gate";
import { openTurnWorkspace } from "@/modules/app/turn/open-workspace";
import { createRepairLoop } from "@/modules/app/turn/repair-loop";
import { runClaudeAgentLoop } from "@/lib/claude-sdk-runner";
import { captureStudioWorkspaceSnapshot } from "@/modules/app/studio-workspace-snapshot";
import { createHash } from "node:crypto";

vi.mock("@/lib/session-events", () => ({ isTurnCancellationRequested: async () => false }));
vi.mock("@/modules/app/studio-workspace-snapshot", () => ({ captureStudioWorkspaceSnapshot: vi.fn() }));
vi.mock("@/lib/claude-sdk-runner", () => ({ runClaudeAgentLoop: vi.fn() }));
const scaffold = [
  "package.json",
  "tsconfig.json",
  "README.md",
  "CLAUDE.md",
  "frontend/src/main.tsx",
  "frontend/src/App.tsx",
  "frontend/vite.config.ts",
  "frontend/index.html",
].map((path) => ({
  path,
  text: readFileSync(resolve(__dirname, "../../../../../platform/e2b-sandbox/webapp-scaffold", path), "utf8"),
}));
const setup = (stack: WebStack) => {
  const map = new Map(scaffold.map((f) => [f.path, f.text]));
  for (const f of environmentFiles(stack, scaffold)) map.set(f.path, f.data);
  if (stack !== "react") {
    map.delete("frontend/src/main.tsx");
    map.delete("frontend/src/App.tsx");
  }
  return Array.from(map, ([path, text]) => ({ path, text }));
};
describe("studio stack preflight", () => {
  it.each([
    ["请用 Vue 3 组件写记账工具", "vue"],
    ["我要一个 Vue3 的排班工具", "vue"],
    ["请用Ｖｕｅ３做地图", "vue"],
    ["用 React 19 做音乐播放器", "react"],
    ["使用 Angular 20 编写仪表盘", "angular"],
    ["Build an Angular app", "angular"],
    ["Can you make a Svelte 5 calendar?", "svelte"],
    ["做一个原生 JS 计时器", "vanilla"],
    ["Build with Vanilla JavaScript", "vanilla"],
    ["只用 HTML、CSS 和 JavaScript", "vanilla"],
    ["不要 React，改用 Vue 3", "vue"],
    ["不用框架，用原生 JavaScript", "vanilla"],
    ["Create a site about Angular", "react"],
    ["关于 Vue 的教程", "react"],
    ["请介绍 Svelte 组件", "react"],
    ["做一个日历", "react"],
    ["用 Angular 写 Vue 课程目录", "angular"],
    ["请把 Vue 项目换成 Angular", "angular"],
    ["Use React instead of Vue", "react"],
    ["不用 React", "vanilla"],
    ["请用 TypeScript 和 Svelte 开发工具", "svelte"],
  ] as const)("resolves %s", (s, stack) => expect(selectStack(s)).toMatchObject({ ok: true, stack }));
  it.each([
    "用 Flutter Web 实现图表",
    "请用 agral 做网页",
    "必须用 Vue 2 创建地图",
    "use SvelteKit",
    "AngularJS app",
    "Use React Native",
    "use Django and Python",
    "Angular 18",
    "技术栈: Dioxus",
    "前端 React 后端 FastAPI",
    "用 React 和 Vue 3",
    "请用 Go 写后端",
    "用 Next.js 做博客",
    "用 SolidJS 实现",
    "用 Vue 3.4 创建表格",
    "用 Flutter Web + Vue 3",
  ])("does not substitute %s", (s) => expect(selectStack(s).ok).toBe(false));
  it("preserves the mounted framework on edits and disallows implicit migration", () => {
    expect(selectStack("修改标题", "svelte")).toMatchObject({ stack: "svelte" });
    expect(selectStack("用 Angular 重写", "svelte").ok).toBe(false);
  });
  it("rejects an unavailable runtime before starting the planner or sandbox", async () => {
    const result = {};
    const agentSpeak = vi.fn();
    expect(
      await openTurnWorkspace({
        params: { message: "用 Flutter Web 做海报", planBeforeWorkspace: true },
        responseLanguage: "Chinese",
        current: { session: null },
        emit: { agentSpeak },
        result,
      } as never)
    ).toBeUndefined();
    expect(result).toMatchObject({ unsupportedStack: expect.stringContaining("Flutter Web") });
    expect(agentSpeak).toHaveBeenCalledOnce();
  });
  it("keeps the stack even when the model forgets it in the draft", async () => {
    const plan = await runStudioPlanGate({
      message: "请用 Angular 做预算报告",
      language: "Chinese",
      firstBuild: true,
      approvalOnly: true,
      env: {} as never,
      generate: async () => JSON.stringify({ summary: "Make a dashboard" }),
      waitForAnswers: async () => ({ __plan_action: "approve" }),
      emit: { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn(), agentDone: vi.fn(), raw: vi.fn() },
    });
    expect(plan.stackSelection).toMatchObject({ stack: "angular" });
    expect(plan.summary).toContain("Angular 20");
  });
});
describe("environment and proof", () => {
  it.each(Object.keys(webStacks) as WebStack[])("mounts the requested entry and rejects unfinished or existing files: %s", (stack) => {
    const files = setup(stack);
    expect(mountedStack(files)).toBe(stack);
    expect(stackIssues(stack, files)).not.toHaveLength(0);
    expect(
      environmentFiles(
        stack,
        scaffold.map((f) => (f.path.endsWith("App.tsx") ? { ...f, text: "user code" } : f))
      )
    ).toEqual([]);
    if (stack !== "react") expect(stackIssues(stack, scaffold)).not.toHaveLength(0);
  });
  it.each(["user.addEventListener('keydown',move)", 'h("input",{onInput:save})', '(click)="save()"', "on:click={save}", "onclick={()=>save()}"])(
    "detects non-JSX interaction %s",
    (text) => {
      expect(detectBrowserDeliveryRequirements({ "frontend/src/app.js": text }).interaction).toBe(true);
    }
  );
});
const snapshot = (id: string, files: typeof scaffold) => ({
  id,
  capturedAt: "2026-12-29T00:00:00.000Z",
  files: files.map((f) => ({ ...f, size: f.text.length, digest: createHash("sha256").update(f.text).digest("hex") })),
});
it("takes a wrong-framework result through the real repair loop without another user turn", async () => {
  const before = snapshot("start", scaffold);
  const wrong = snapshot(
    "wrong",
    scaffold.map((f) => (f.path.endsWith("/App.tsx") ? { ...f, text: "export default () => <main>Wrong</main>" } : f))
  );
  const fixed = snapshot(
    "fixed",
    setup("svelte").map((f) => (f.path.endsWith(".svelte") ? { ...f, text: "<main>Budget report</main>" } : f))
  );
  const agent = vi.mocked(runClaudeAgentLoop);
  agent.mockResolvedValue({ stopReason: "end_turn", messages: [] } as never);
  vi.mocked(captureStudioWorkspaceSnapshot).mockImplementation(async () => (agent.mock.calls.length === 1 ? wrong : fixed));
  const checkpoint = { nodeStates: [], artifacts: [], fileDiff: [], gates: [{ gate: "browser", required: true }] };
  const gate = vi.fn(async () => ({ status: "passed", evidence: ["ok"] }));
  const send = vi.fn();
  const run = createRepairLoop({
    implementationPriorHistory: [],
    target: "svelte",
    enforceStack: true,
    turnId: "one",
    params: { message: "Use Svelte for budgeting" },
    implementationRequest: "Use Svelte for budgeting",
    beforeWorkspaceSnapshot: before,
    repair: { checkpoint },
    workspace: { sandbox: {} },
    session: { workDir: "/project", buildSessionId: "other" },
    send,
    emit: { log: vi.fn() },
    rememberTurnFileDiff: vi.fn(),
    services: {
      log: { warn: vi.fn() },
      runtime: { syncDependenciesForManifestChange: vi.fn(async () => {}), autoInstallMissingDepsFromNextLog: vi.fn() },
      studioBuildRuntime: { checkpointImplementation: async (_: unknown, __: unknown, afterSnapshot: unknown) => ({ ...checkpoint, afterSnapshot }) },
      gates: { verifyGeneratedAppRender: async () => ({ ok: true, issues: [] }), evaluateStudioBuildGate: gate },
    },
  } as never);
  expect(await run("Build the report")).toMatchObject({ stopReason: "end_turn" });
  expect(agent).toHaveBeenCalledTimes(2);
  expect(agent.mock.calls[1][2]).toContain("Wrong entry framework");
  for (const args of agent.mock.calls) {
    expect(args[5]?.transcriptScopeId).toBe("one");
    expect(args[5]?.systemPrompt).toContain("Svelte 5");
  }
  expect(gate).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ stage: "repair-running" }));
});

import { plannerStack } from "@/modules/app/turn/stack-selection";
import { readableSourcePath } from "@/modules/app/snapshots/source-policy";

it("accepts grounded planner mentions, but cannot invent an environment or dependency", () => {
  expect(plannerStack(["UI shall run on the Svelte 5 runtime"], "Svelte 5")).toMatchObject({ ok: true, stack: "svelte" });
  expect(plannerStack(["render the dashboard with Dioxus"], "Dioxus")).toMatchObject({ ok: false });
  expect(plannerStack(["Build a map"], "Angular")).toBeUndefined();
  expect(plannerStack(["A course about Flutter"], "Flutter")).toBeUndefined();
  expect(plannerStack(["Do not use Vue 3"], "Vue 3")).toBeUndefined();
  expect(plannerStack(["build with npm; rm"], "npm; rm")).toBeUndefined();
  expect(plannerStack(["use Preact"], "react")).toBeUndefined();
});

it("keeps export filtering for private files and supports Svelte components", () => {
  expect(readableSourcePath("frontend/src/App.svelte")).toBe(true);
  expect(readableSourcePath("private/App.svelte")).toBe(false);
  expect(readableSourcePath("frontend/src/credentials.svelte")).toBe(false);
});

it("rejects a technology named only in an unsupported planner revision before implementation", async () => {
  const waitForAnswers = vi.fn(async () => ({ __plan_action: "revise", __plan_feedback: "使用 Flutter Web" }));
  const result = await runStudioPlanGate({
    message: "使用 Vue 3 实现地图",
    language: "Chinese",
    approvalOnly: true,
    env: {} as never,
    generate: async () => JSON.stringify({ summary: "Build a map" }),
    waitForAnswers,
    emit: { agentEnter: vi.fn(), agentDone: vi.fn(), agentQuestion: vi.fn(), agentSpeak: vi.fn(), raw: vi.fn() },
  });
  expect(result.stackSelection).toMatchObject({ ok: false });
  expect(waitForAnswers).toHaveBeenCalledOnce();
});

import { installEnvironment } from "@/modules/app/turn/web-environment";
import { buildStudioImplementationPrompt } from "@/modules/app/studio-implementation-prompts";

describe("native projects from the first request", () => {
  it.each(["vue", "svelte", "angular", "vanilla"] as const)("retires the pristine JSX scaffold and all stale guidance for %s", (stack) => {
    const files = setup(stack);
    expect(files.some((f) => f.path.endsWith(".tsx"))).toBe(false);
    for (const path of ["package.json", "frontend/vite.config.ts", "tsconfig.json", "frontend/index.html", "CLAUDE.md", "README.md"]) {
      expect(files.find((f) => f.path === path)?.text).not.toMatch(/React|react-jsx|@vitejs\/plugin-react|"react"|App\.tsx|main\.tsx/);
    }
    expect(files.some((f) => f.path === "frontend/src/" + webStacks[stack].file)).toBe(true);
    expect(environmentFiles(stack, [...scaffold, { path: "frontend/src/" + webStacks[stack].file, text: "mine" }])).toEqual([]);
  });

  it("fails without modifying the sandbox if any starter was edited between plan and implementation", async () => {
    const fs = {
      write: vi.fn(),
      remove: vi.fn(),
      exists: async () => false,
      read: async (path: string) => (path.endsWith("App.tsx") ? "changed" : scaffold.find((f) => path.endsWith("/" + f.path))?.text),
    };
    await expect(installEnvironment(fs as never, "/project", environmentFiles("vue", scaffold), scaffold)).rejects.toThrow("Starter changed");
    expect(fs.write).not.toHaveBeenCalled();
    expect(fs.remove).not.toHaveBeenCalled();
  });

  it("selects a Vue component and preserves the template through export and interaction detection", () => {
    const req = "请使用 Vue 3 响应式状态开发温度换算";
    const prompt = buildStudioImplementationPrompt({
      target: "vue",
      userMessage: req,
      messageForClaude: req,
      directPatchMode: false,
      implementationContext: req,
      lastImplSummary: "",
      isBugFixIteration: false,
      persistenceRequired: false,
    });
    expect(prompt).toContain("App.vue");
    expect(prompt).not.toContain("App.tsx");
    expect(readableSourcePath("frontend/src/App.vue")).toBe(true);
    expect(readableSourcePath("frontend/src/private/App.vue")).toBe(false);
    const component =
      '<script setup lang="ts">import {ref} from "vue"; const n=ref(0);</script><template><button @click.prevent="n++">{{n}}</button></template>';
    expect(detectBrowserDeliveryRequirements({ "frontend/src/App.vue": component }).interaction).toBe(true);
    const valid = setup("vue").map((f) => (f.path.endsWith("App.vue") ? { ...f, text: component } : f));
    expect(stackIssues("vue", valid, false, req)).toEqual([]);
    for (const path of ["frontend/index.html", "frontend/src/main.ts", "frontend/vite.config.ts", "frontend/src/App.vue", "package.json"]) {
      expect(
        stackIssues(
          "vue",
          valid.filter((f) => f.path !== path)
        )
      ).not.toEqual([]);
    }
    const wrong = valid.map((f) => (f.path.endsWith("App.vue") ? { ...f, text: component.replace("ref(0)", "0") } : f));
    expect(stackIssues("vue", [...wrong, { path: "frontend/src/detached.vue", text: component }], false, req)).not.toEqual([]);
    expect(stackIssues("vue", [...valid, { path: "frontend/src/main.tsx", text: "import React from 'react'" }])).not.toEqual([]);
  });
  it.each([
    ["用 Vue 3 做一个讲 React 的网站", "vue"],
    ["Vue 或 Angular 都行", "vue"],
    ["Avoid using Vue 3 components", "react"],
  ])("handles distinct technology roles in %s", (request, stack) => {
    expect(selectStack(request)).toMatchObject({ ok: true, stack });
  });
});

it("accepts the reviewed production body while keeping the transient component gate",()=>{
  const original = scaffold.map(f=>f.path==="frontend/index.html"?{...f,text:f.text.replace("<body>",'<body data-atoms-transient-scaffold="v1">\n    <!-- ATOMS_TRANSIENT_SCAFFOLD_V1 -->')}:f);
  const writes=environmentFiles("vue",original);
  expect(writes.find(f=>f.path==="frontend/index.html")?.data).toContain("/src/main.ts");
  expect(writes.find(f=>f.path==="frontend/index.html")?.data).not.toContain("SCAFFOLD");
  expect(writes.find(f=>f.path.endsWith("App.vue"))?.data).toContain("ATOMS_TRANSIENT_SCAFFOLD_V1");
});
it("restores files and dependencies after a failed preview restart", async()=>{
  const store=new Map(scaffold.map(f=>["/app/"+f.path,f.text]));
  store.set("/app/package-lock.json","original");
  const original=new Map(store);
  const fs={exists:(p:string)=>store.has(p), read:(p:string)=>store.get(p),
    remove:(p:string)=>store.delete(p),write:(p:string|{path:string,data:string}[],d:string)=>{
      if(typeof p==="string")store.set(p,d);else p.forEach(f=>store.set(f.path,f.data));
    }};
  let calls=0;
  await expect(installEnvironment(fs as never,"/app",environmentFiles("vue",scaffold),scaffold, async()=>{
    if(++calls===1){store.set("/app/package-lock.json","changed");throw Error("restart failed")}
  })).rejects.toThrow("restart failed");
  expect(calls).toBe(2);
  expect(store).toEqual(original);
});
