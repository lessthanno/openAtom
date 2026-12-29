import "./studio-restore.setup";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BuildAppBody } from "@/modules/app/dto";
import { runStudioPlanGate } from "@/modules/app/studio-plan-gate";
import { authorizeImplementation } from "@/modules/app/turn/authorize-implementation";
import { prepareBuildCheckpoint } from "@/modules/app/turn/prepare-checkpoint";
import { planBuild } from "@/modules/app/turn/plan-build";
import { publicStudioBuildCheckpoint } from "@/modules/app/studio-build-checkpoint-projection";
import { StudioBuildRuntimeService } from "@/modules/app/studio-build-runtime.service";

vi.mock("@/modules/app/studio-workspace-snapshot", () => ({ captureStudioWorkspaceSnapshot: async () => ({ id: "before", files }) }));
vi.mock("@/lib/studio-scaffold-layout", () => ({ migrateStudioScaffoldLayout: async () => {} }));

const prompt = "创建任务清单，刷新后保留，支持勾选和删除。";
const options = ["整理: 请用 Vue 3 创建任务清单，支持编辑和清空已完成", "计划版: 包含整理的所有功能，增加日期", "其他: 使用 Angular 20"];
const emit = {
  phase: vi.fn(),
  raw: vi.fn(),
  agentEnter: vi.fn(),
  agentSpeak: vi.fn(),
  agentQuestion: vi.fn(),
  agentDone: vi.fn(),
  log: vi.fn(),
  fileEdit: vi.fn(),
};
async function discussion(choices?: string[]) {
  const body = BuildAppBody.parse({
    planningRetry: { skipped: false, pairs: [{ question: "范围", answer: options[1], options: choices }] },
  });
  const waitForAnswers = vi.fn().mockResolvedValue({ __plan_action: "approve" });
  if (!choices) waitForAnswers.mockResolvedValueOnce({ missing_scope: "请用 Svelte 5 创建任务清单，支持编辑" });
  const generate = vi.fn().mockResolvedValue('{"summary":"add","brief":"add only"}');
  const plan = await runStudioPlanGate({
    planningRetry: body.planningRetry,
    firstBuild: true,
    message: prompt,
    emit,
    waitForAnswers,
    generate,
    language: "Chinese",
    env: {} as never,
  });
  expect(waitForAnswers).toHaveBeenCalledTimes(choices ? 1 : 2);
  expect(generate).toHaveBeenCalledOnce();
  return plan;
}

const files = [
  "package.json",
  "tsconfig.json",
  "README.md",
  "CLAUDE.md",
  "frontend/src/main.tsx",
  "frontend/src/App.tsx",
  "frontend/vite.config.ts",
  "frontend/index.html",
].map((path) => ({ path, text: readFileSync(resolve(__dirname, "../../../../../platform/e2b-sandbox/webapp-scaffold", path), "utf8") }));
function fixture(prior?: any) {
  const findFirst = vi.fn().mockResolvedValue(prior);
  const calls = { findFirst, prepare: vi.fn(async (_id, checkpoint) => checkpoint), beginImplementation: vi.fn().mockResolvedValue("run") };
  return {
    calls,
    ctx: {
      result: {},
      params: { message: "继续" },
      emit,
      studioBuildGraphRef: { current: null },
      session: {},
      services: { prisma: { studioBuildExecution: { findFirst } }, studioBuildRuntime: calls },
      normalizedHistory: [],
      messageForClaude: "继续",
      workspace: { sandbox: { files: { write: vi.fn() } } },
      beforeWorkspaceSnapshot: { id: "before", files },
      studioExecutionId: "studio:s:t2",
      durableStudioBuildSessionId: "s",
      persistedStudioResume: {
        runtimeState: {
          messages: [
            { role: "user", content: prompt },
            { role: "assistant", content: "设计完成" },
          ],
          toolArtifacts: [{ agentKey: "impl", toolName: "Write", state: "done" }],
        },
      },
    },
  };
}
async function prepare(ctx: ReturnType<typeof fixture>["ctx"], skill = "") {
  return prepareBuildCheckpoint({
    ...ctx,
    turnId: "t2",
    buildSessionId: "s",
    session: { sessionId: "sid", workDir: "/app" },
    services: {
      ...ctx.services,
      snapshots: { loadPersistedStudioResumeData: async () => ctx.persistedStudioResume },
      runtime: {},
      log: { warn: vi.fn() },
    },
    recordTurnIncrement: vi.fn(),
    workspace: { sandbox: { files: { read: async (path: string) => (path.endsWith("/SKILL.md") ? skill : ""), write: vi.fn() } } },
  } as never);
}
const actions = { edit: true, clearCompleted: true };
async function firstAttempt() {
  const { ctx, calls } = fixture();
  const approvedPlan = {
    summary: "任务清单",
    brief: "使用 Vue 3",
    stackSelection: { ok: true, stack: "vue", explicit: true },
    taskActions: actions,
  };
  const first = await authorizeImplementation({
    ...ctx,
    params: { message: prompt },
    studioExecutionId: "studio:s:t1",
    engineerSkillMd: "build",
    approvedPlan,
  } as never);
  expect(first?.target).toBe("vue");
  expect(calls.findFirst).not.toHaveBeenCalled();
  const checkpoint = JSON.parse(JSON.stringify(calls.prepare.mock.calls[0][1]));
  return { executionId: checkpoint.executionId, status: "FAILED", checkpoint: { ...checkpoint, status: "failed" } };
}

describe("recover approved scope", () => {
  it("requires fresh approval while resolving an exact tier reference", async () => {
    const plan = await discussion(options);
    expect(plan.stackSelection).toMatchObject({ stack: "vue" });
    expect(plan.taskActions).toEqual({ ...actions, networkRecovery: true });
  });
  it("does not invent missing options in old packets", async () => {
    const plan = await discussion();
    expect(plan.stackSelection).toMatchObject({ stack: "svelte" });
    expect(plan.taskActions).toEqual({ networkRecovery: true, edit: true, clearCompleted: false });
  });
  it("passes real reconstructed SKILL.md through authorization without another discovery call", async () => {
    const prior = await firstAttempt();
    expect(publicStudioBuildCheckpoint(prior.checkpoint)).not.toHaveProperty("studioScope");
    const { ctx, calls } = fixture(prior);
    const partial = await planBuild((await prepare(ctx))!);
    expect(partial?.engineerSkillMd).toContain("Resume Contract");
    const next = await authorizeImplementation(partial!);
    expect(next).toMatchObject({ target: "vue", taskActions: actions, restoreAfterReload: true, persistenceRequired: true });
    expect(calls.beginImplementation).toHaveBeenCalledOnce();
    expect(calls.findFirst.mock.calls[0][0].where).toEqual({ buildSessionId: "s", executionId: { not: "studio:s:t2" } });
  });
  it.each(["DELIVERED", "CANCELLED", "IMPLEMENTING", "IMPLEMENTED", "FINALIZING", "COMPLETED"])(
    "never borrows scope from %s",
    async (status) => {
      const { ctx, calls } = fixture({ ...(await firstAttempt()), status });
      if (["DELIVERED", "CANCELLED", "COMPLETED"].includes(status)) {
        const next = await authorizeImplementation((await planBuild((await prepare(ctx))!))!);
        expect(next?.taskActions).toBeUndefined();
      } else {
        expect(await prepare(ctx)).toBeUndefined();
        expect(ctx.result).toMatchObject({ error: expect.stringMatching(/unsettled/) });
        expect(calls.prepare).not.toHaveBeenCalled();
        expect(calls.beginImplementation).not.toHaveBeenCalled();
      }
    },
  );
  it("restores an exact approved request before the first mutation", async () => {
    const { ctx } = fixture(await firstAttempt());
    ctx.persistedStudioResume.runtimeState.toolArtifacts = [];
    const partial = await planBuild((await prepare(ctx))!);
    expect(partial?.engineerSkillMd).toContain("Resume Contract");
    expect(partial?.recoveredScope).toMatchObject({ stack: "vue", taskActions: actions });
  });
  it("does not inject the old plan into an unrelated request", async () => {
    const { ctx } = fixture(await firstAttempt());
    ctx.params.message = "用 React 19 创建天气应用";
    const next = await authorizeImplementation((await planBuild((await prepare(ctx))!))!);
    expect(next?.target).toBe("react");
    expect(next?.taskActions).toBeUndefined();
  });
  it.each(["COMPLETED", "IMPLEMENTING"])("allows unrelated edits after %s", async (status) => {
    const { ctx, calls } = fixture({ ...(await firstAttempt()), status });
    ctx.params.message = "Change the title";
    expect(await prepare(ctx, "# Prior application")).toMatchObject({ directPatchMode: true, previousScope: undefined });
    expect(calls.prepare).toHaveBeenCalledOnce();
  });
  it("accepts a legacy completed project without reading any saved source", async () => {
    const { ctx, calls } = fixture({ status: "COMPLETED", executionId: "old" });
    expect(await prepare(ctx, "# Prior application")).toMatchObject({ directPatchMode: true });
    expect(calls.findFirst).toHaveBeenCalledOnce();
  });
  it("saves the approved receipt before the first implementation model call", async () => {
    const { ctx, calls } = fixture();
    ctx.params.message = prompt;
    const initialPlan = await discussion(options);
    const state = await prepare(Object.assign(ctx, { initialPlan }));
    const checkpoint = JSON.parse(JSON.stringify(calls.prepare.mock.calls[0][1]));
    expect(checkpoint.studioScope).toMatchObject({ stack: "vue", taskActions: actions });
    expect(JSON.stringify(checkpoint.studioScope)).not.toContain(prompt);
    expect(state?.previousScope).toEqual(checkpoint.studioScope);
    expect(calls.beginImplementation).not.toHaveBeenCalled();
  });
  it("ignores missing legacy metadata even on a failed project", async () => {
    const prior = await firstAttempt();
    delete prior.checkpoint.studioScope;
    const { ctx, calls } = fixture(prior);
    const result = await prepare(ctx, "# Prior application");
    expect(result?.previousScope).toBeUndefined();
    expect(calls.prepare).toHaveBeenCalledOnce();
  });
  it("preserves scoped provisional checkpoints without resetting a paid lease", async () => {
    const { checkpoint } = await firstAttempt();
    const existing = { ...checkpoint, status: "awaiting_runtime" };
    const store = {
      loadCheckpoint: vi.fn().mockResolvedValue(existing),
      getExecutionStatus: vi.fn().mockResolvedValue("IMPLEMENTING"),
      saveCheckpoint: vi.fn(),
    };
    const runtime = new StudioBuildRuntimeService(store as never);
    const out = await runtime.prepare("s", { ...existing, studioScope: undefined, nodeStates: [] }, existing.beforeSnapshot);
    expect(out).toBe(existing);
    expect(store.saveCheckpoint).not.toHaveBeenCalled();
  });
});
