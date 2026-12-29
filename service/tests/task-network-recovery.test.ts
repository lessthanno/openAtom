import { describe, expect, it, vi } from "vitest";
import ts from "typescript";
import { runStudioPlanGate } from "@/modules/app/studio-plan-gate";
import { taskProofArgs } from "@/modules/app/task-action-proof";
import { initialScope, recoverScope } from "@/modules/app/turn/recovery-scope";
import { buildStudioImplementationPrompt, taskNetworkInstruction } from "@/modules/app/studio-implementation-prompts";
import { taskSyncSource } from "@/modules/app/turn/task-sync-starter";

const request = "请用 Vue 3 创建可交互的任务清单，支持新增、勾选完成、删除，刷新后保留。";
const approve = { __plan_action: "approve" };
function plan(message = request, firstBuild = true, revision?: string) {
  const waitForAnswers = vi.fn().mockResolvedValue(approve);
  if (revision) waitForAnswers.mockResolvedValueOnce({ __plan_action: "revise", __plan_feedback: revision });
  return runStudioPlanGate({
    message, firstBuild, language: "Chinese", env: {} as never, waitForAnswers,
    emit: { raw: vi.fn(), agentEnter: vi.fn(), agentDone: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn() },
    generate: async () => JSON.stringify({ summary: "清单使用浏览器本地存储。", brief: "把任务保存到 localStorage，断网加入离线队列。" }),
    planningRetry: { skipped: true, pairs: [] },
  });
}

describe("first-build task network contract", () => {
  it("includes basic lists without edit or bulk actions, correcting conflicting storage copy in Chinese", async () => {
    const result = await plan();
    expect(result.taskActions).toEqual({ edit: false, clearCompleted: false, networkRecovery: true });
    expect(taskProofArgs(result.taskActions)).toContain("--verify-task-network");
    for (const text of [result.summary, result.brief]) {
      expect(text).toContain("服务端");
      expect(text).toContain("不重复提交");
      expect(text).not.toMatch(/浏览器本地|localStorage|离线队列|Edit a task/);
    }
    expect(initialScope(request, result)).toMatchObject({ database: true, restoreAfterReload: true });
  });
  it.each(["任务列表", "待办应用", "task list", "to-do app", "todo list"])("applies to %s regardless of frontend", async subject => {
    const result = await plan("做一个 " + subject + "，能编辑和清空已完成");
    expect(result.taskActions).toEqual({ edit: true, clearCompleted: true, networkRecovery: true });
  });
  it.each(["静态任务清单展示页", "任务清单，不用后端", "待办列表，仅保存在本地", "只读任务清单", "待办应用，不要删除功能",
    "Build a local-only todo list", "Create a task list mockup", "A landing page for my task app", "2048 数字游戏", "做一个收支账本"])(
    "does not impose new network probes for %s", async message => {
      expect((await plan(message)).taskActions?.networkRecovery).toBeUndefined();
    });
  it("leaves iterative plans alone and honors storage opt-outs in revisions", async () => {
    expect((await plan(request, false)).taskActions).toBeUndefined();
    const revised = await plan(request, true, "改为仅用本地存储，不需要后端。");
    expect(revised.taskActions).toBeUndefined();
    expect(initialScope(request, revised).database).toBe(false);
    expect(revised.summary).not.toContain("在服务端");
  });
  it("respects explicit record storage without interpreting a player selector as local-only", async () => {
    for (const message of ["制作任务清单，使用 localStorage 保存任务", "Create a task list using IndexedDB"]) {
      const result = await plan(message);
      expect(result.taskActions).toBeUndefined();
      expect(initialScope(message, result).database).toBe(false);
    }
    for (const message of ["制作待办列表，用 localStorage 保存用户标识", "任务清单，不要用 localStorage 保存任务"]) {
      expect((await plan(message)).taskActions?.networkRecovery).toBe(true);
    }
  });
  it.each([true, false])("restores the marker only if approved in the original receipt (%s)", async marked => {
    const result = await plan(request + "支持编辑");
    if (!marked) delete result.taskActions?.networkRecovery;
    const scope = initialScope(request, result);
    const findFirst = vi.fn().mockResolvedValueOnce({ executionId: "prior", status: "FAILED" }).mockResolvedValueOnce({
      status: "FAILED", checkpoint: { status: "failed", executionId: "prior", studioScope: JSON.parse(JSON.stringify(scope)) },
    });
    const recovered = await recoverScope({ studioBuildExecution: { findFirst } } as never, "session", "new", request);
    expect(recovered).toEqual(scope);
    expect(taskProofArgs(scope.taskActions).includes("--verify-task-network")).toEqual(marked);
  });
  it("does not ask task lists to replay game progress and keeps game rules unchanged", () => {
    const input = { target: "react" as const, lastImplSummary: "", persistenceRequired: true, directPatchMode: false,
      isBugFixIteration: false, messageForClaude: request, userMessage: request, implementationContext: request };
    expect(buildStudioImplementationPrompt({ ...input, taskNetwork: true })).not.toContain("retry after reconnect");
    expect(buildStudioImplementationPrompt({ ...input, restoreBoard: true })).toContain("retry after reconnect");
    expect(taskNetworkInstruction("Chinese")).toContain("尚未同步");
    expect(taskNetworkInstruction("English")).toContain("Never replay writes");
  });
});

// Execute the exact starter emitted to Vite. No sandbox, browser, SDK or network.
type Row = { id: string; title: string; completed: boolean; version: number };
type View = { tasks: Row[]; draft: string; phase: string; conflict: boolean; needsSync: boolean };
type Client = { setDraft(text: string): void; add(): Promise<boolean>; write(m: string, path: string, body?: unknown): Promise<boolean>; dispose(): void; retry(): void };
const js = ts.transpileModule(taskSyncSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function fixture() {
  const events = new EventTarget();
  const items = new Map<string, string>();
  const storage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => items.set(k, v), removeItem: (k: string) => items.delete(k) };
  const send = vi.fn();
  const module = {} as { connectTasks(render: (v: View) => void): Client };
  new Function("exports", "window", "localStorage", "sessionStorage", "fetch", js)(module, events, storage, storage, send);
  let view: View;
  const mount = () => module.connectTasks(v => { view = v; });
  return { send, mount, view: () => view, online: () => events.dispatchEvent(new Event("online")),
    methods: () => send.mock.calls.map(([, req]) => req.method) };
}
const row: Row = { id: "t", title: "task", completed: false, version: 1 };
const rows = (tasks: Row[] = [row]) => Response.json({ tasks });
const flush = () => new Promise(resolve => setImmediate(resolve));
const offline = new Error("simulated transport failure");

describe("emitted task data client", () => {
  it.each(["PATCH", "DELETE"])("does not replay %s whether the server committed or not", async method => {
    for (const committed of [false, true]) {
      const app = fixture();
      app.send.mockResolvedValueOnce(rows()).mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
      const sync = app.mount();
      await flush();
      const next = committed ? method === "PATCH" ? [{ ...row, completed: true, version: 2 }] : [] : [row];
      await sync.write(method, method === "PATCH" ? "/t" : "/t?version=1", method === "PATCH" ? { version: 1, completed: true } : undefined);
      expect(app.view()).toMatchObject({ tasks: [row], phase: "offline" });
      sync.setDraft("still editing");
      expect(await sync.add()).toBe(false);
      expect(await sync.write(method, "/t")).toBe(false);
      app.send.mockResolvedValueOnce(rows(next));
      app.online();
      expect(app.view()).toMatchObject({ needsSync: true, phase: "checking" });
      await flush();
      expect(app.methods()).toEqual(["GET", method, "GET", "GET"]);
      expect(app.view()).toMatchObject({ tasks: next, draft: "still editing", phase: "ready", needsSync: false });
      expect(new Set(app.send.mock.calls.map(([, req]) => req.headers["X-Player"])).size).toBe(1);
      sync.dispose();
    }
  });
  it.each(["initial", "after write"])("coalesces online events before pending GET rejects (%s)", async when => {
    const app = fixture();
    let reject!: (reason: Error) => void;
    const delayed = new Promise<Response>((_, fail) => { reject = fail; });
    if (when === "after write") app.send.mockResolvedValueOnce(rows()).mockRejectedValueOnce(offline);
    app.send.mockReturnValueOnce(delayed).mockResolvedValueOnce(rows());
    const sync = app.mount();
    await flush();
    const write = when === "after write" ? sync.write("DELETE", "/t?version=1") : undefined;
    await flush();
    expect(app.view().phase).toEqual("checking");
    for (let i = 0; i < 8; i++) app.online();
    reject(offline);
    await write;
    await flush();
    expect(app.methods()).toEqual(when === "after write" ? ["GET", "DELETE", "GET", "GET"] : ["GET", "GET"]);
    expect(app.view()).toMatchObject({ tasks: [row], phase: "ready" });
    sync.dispose();
  });
  it("keeps the initial offline state through non-2xx and malformed GET, then recovers manually", async () => {
    const app = fixture();
    app.send.mockRejectedValueOnce(offline).mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ tasks: [{ id: "t" }] })).mockResolvedValueOnce(rows());
    const sync = app.mount();
    await flush();
    sync.setDraft("typed offline");
    for (let i = 0; i < 3; i++) {
      expect(app.view()).toMatchObject({ phase: "offline", draft: "typed offline" });
      expect(await sync.add()).toBe(false);
      sync.retry();
      await flush();
    }
    expect(app.view()).toMatchObject({ phase: "ready", draft: "typed offline" });
    expect(app.methods()).toEqual(["GET", "GET", "GET", "GET"]);
    sync.dispose();
  });
  it.each([true, false])("restores an unacknowledged add draft and reconciles by operation ID, committed=%s", async committed => {
    const app = fixture();
    app.send.mockResolvedValueOnce(rows([])).mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    const first = app.mount();
    await flush();
    first.setDraft("new");
    await first.add();
    expect(app.view()).toMatchObject({ phase: "offline", draft: "new" });
    const { opId } = JSON.parse(app.send.mock.calls[1][1].body);
    const added = { ...row, id: opId, title: "new" };
    first.dispose();
    app.send.mockResolvedValueOnce(rows(committed ? [added] : []));
    const next = app.mount();
    await flush();
    expect(app.methods()).toEqual(["GET", "POST", "GET", "GET"]);
    expect(app.view().draft).toBe(committed ? "" : "new");
    if (!committed) {
      app.send.mockResolvedValueOnce(Response.json({ task: added })).mockResolvedValueOnce(rows([added]));
      expect(await next.add()).toBe(true);
      expect(JSON.parse(app.send.mock.calls[4][1].body).opId).toEqual(opId);
    }
    expect(app.view()).toMatchObject({ draft: "", tasks: [added], phase: "ready" });
    next.dispose();
  });
  it("keeps later draft input and never silently retries a stale update", async () => {
    const app = fixture();
    const edited = { ...row, title: "other tab", version: 2 };
    app.send.mockResolvedValueOnce(rows()).mockResolvedValueOnce(new Response(null, { status: 409 })).mockResolvedValueOnce(rows([edited]));
    const sync = app.mount();
    await flush();
    sync.setDraft("preserve");
    await sync.write("PATCH", "/t", { version: 1, title: "mine" });
    app.online();
    expect(app.methods()).toEqual(["GET", "PATCH", "GET"]);
    expect(app.view()).toMatchObject({ conflict: true, draft: "preserve", tasks: [edited] });
    sync.dispose();
  });
  it("keeps newer draft text on confirmed add, and blocks a stale read from replacing a newer version", async () => {
    const app = fixture();
    const newest = { ...row, version: 3 };
    app.send.mockResolvedValueOnce(rows([newest])).mockResolvedValueOnce(Response.json({ ok: true }));
    const sync = app.mount();
    await flush();
    sync.setDraft("first");
    const adding = sync.add();
    const { opId } = JSON.parse(app.send.mock.calls[1][1].body);
    const extra = { ...row, id: opId, title: "first" };
    app.send.mockResolvedValueOnce(rows([newest, extra]));
    sync.setDraft("second");
    expect(await adding).toBe(true);
    expect(app.view().draft).toBe("second");
    app.send.mockRejectedValueOnce(offline).mockResolvedValueOnce(rows([row, extra]));
    await sync.write("PATCH", "/t", { version: 3, completed: true });
    expect(app.view()).toMatchObject({ tasks: [newest, extra], phase: "offline", needsSync: true, draft: "second" });
    sync.dispose();
  });
});
