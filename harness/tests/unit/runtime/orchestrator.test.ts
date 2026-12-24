import { describe, expect, it, vi } from "vitest";

import { ClaudeCliError, type RunEvent } from "@/llm/claude-cli";
import type { StudioBuildGraph } from "@/builder/build-graph";
import { orchestrate } from "@/runtime/orchestrator";
import {
  SingleTurnStudioCheckpointStore,
  type StudioBuildRuntimeAdapter,
  type StudioCapabilityExecutionContext,
  type StudioGateEvaluationContext,
  type WorkspaceSnapshot,
} from "@/runtime/studio-build-runtime";
import type { OrchestratorEvent, OrchestratorRequest } from "@/types";

function makeRunner(scripts: RunEvent[][], onCall?: (call: number) => void) {
  let call = 0;
  return async function* (_userPrompt: string, _systemPrompt: string) {
    onCall?.(call);
    const events = scripts[call] ?? [{ kind: "token", text: "" }];
    call++;
    for (const ev of events) yield ev as RunEvent;
  };
}

function plannerPlan(productType: "agent" | "web", extra: Array<{ personaKey: string; mission: string }> = []) {
  return JSON.stringify({
    intent: "test build",
    productType,
    roster: [{ personaKey: "planner", mission: "Pick the team" }, ...extra],
    rationale: "smoke test",
  });
}

async function collect(
  req: OrchestratorRequest,
  scripts: RunEvent[][],
  askUser?: (questions: Array<{ id: string; q: string; type: "choice" | "text" }>, requestId?: string) => Promise<Record<string, string>>,
  hooks: {
    onBuildGraph?: (graph: StudioBuildGraph) => void;
    onCapabilityRoute?: (node: StudioBuildGraph["nodes"][number], graph: StudioBuildGraph) => void | Promise<void>;
    onRunnerCall?: (call: number) => void;
    isCancellationRequested?: () => boolean | Promise<boolean>;
  } = {}
): Promise<OrchestratorEvent[]> {
  const events: OrchestratorEvent[] = [];
  const runner = makeRunner(scripts, hooks.onRunnerCall);
  const opts: Parameters<typeof orchestrate>[1] = {
    runner: runner as unknown as typeof import("@/llm/claude-cli").runClaude,
  };
  if (askUser) opts.askUser = askUser;
  if (hooks.onBuildGraph) opts.onBuildGraph = hooks.onBuildGraph;
  if (hooks.onCapabilityRoute) opts.onCapabilityRoute = hooks.onCapabilityRoute;
  if (hooks.isCancellationRequested) opts.isCancellationRequested = hooks.isCancellationRequested;
  for await (const event of orchestrate(req, opts)) {
    events.push(event);
  }
  return events;
}

describe("orchestrate", () => {
  it("does not start the planner LLM call when the turn is already cancelled", async () => {
    const onRunnerCall = vi.fn<(call: number) => void>();
    const events = await collect(
      { input: "build a dashboard", buildType: "app", hasGithubUrl: false },
      [[{ kind: "token", text: plannerPlan("web") }]],
      undefined,
      {
        onRunnerCall,
        isCancellationRequested: async () => true,
      }
    );
    expect(onRunnerCall).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "plan")).toBe(false);
  });

  it("does not start the designer LLM call when cancellation arrives after planning", async () => {
    let cancelled = false;
    const onRunnerCall = vi.fn((call: number) => {
      if (call === 0) cancelled = true;
    });
    const events = await collect(
      { input: "build a dashboard", buildType: "app", hasGithubUrl: false },
      [[{ kind: "token", text: plannerPlan("web", [{ personaKey: "designer", mission: "Set visual direction" }]) }], [{ kind: "token", text: "must not run" }]],
      undefined,
      { onRunnerCall, isCancellationRequested: async () => cancelled }
    );
    expect(onRunnerCall).toHaveBeenCalledTimes(1);
    expect(events.some((event) => event.type === "agent_enter" && event.agent.key === "designer")).toBe(false);
  });

  it("passes the cancellation probe into the planner runner and stops cleanly", async () => {
    let cancelled = false;
    let observed = false;
    const runner = async function* (_userPrompt: string, _systemPrompt: string, options?: { isCancellationRequested?: () => boolean | Promise<boolean> }) {
      yield { kind: "boot", text: "Thinking…" } as RunEvent;
      cancelled = true;
      observed = Boolean(await options?.isCancellationRequested?.());
      if (observed) throw new ClaudeCliError("cancelled", "Studio turn cancelled");
      yield { kind: "token", text: plannerPlan("web") } as RunEvent;
    };
    const events: OrchestratorEvent[] = [];
    for await (const event of orchestrate(
      { input: "build a dashboard", buildType: "app", hasGithubUrl: false },
      { runner: runner as unknown as typeof import("@/llm/claude-cli").runClaude, isCancellationRequested: async () => cancelled }
    )) {
      events.push(event);
    }
    expect(observed).toBe(true);
    expect(events.some((event) => event.type === "error" || event.type === "plan")).toBe(false);
  });
  it("runs a single planner round and emits a plan event", async () => {
    const req: OrchestratorRequest = {
      input: "make me an agent",
      buildType: "agent",
      hasGithubUrl: false,
    };
    const events = await collect(req, [[{ kind: "token", text: plannerPlan("agent") }]]);

    const planEvent = events.find((e) => e.type === "plan");
    expect(planEvent).toBeDefined();
    if (planEvent && planEvent.type === "plan") {
      expect(planEvent.fromPlanner).toBe(true);
      expect(planEvent.plan.productType).toBe("agent");
      // roster normalized to planner-only for agent productType
      expect(planEvent.plan.roster).toHaveLength(1);
      expect(planEvent.plan.roster[0]?.personaKey).toBe("planner");
    }
    // planner agent_done should appear
    expect(events.some((e) => e.type === "agent_done")).toBe(true);
  });

  it("emits only safe durable progress milestones and never publishes raw model thinking", async () => {
    const thinkingCanary = "PRIVATE_THINKING_CANARY_7f2f";
    const events = await collect({ input: "build a dashboard", buildType: "app", hasGithubUrl: false }, [
      [
        { kind: "boot", text: "Thinking…" },
        { kind: "thinking", text: thinkingCanary },
        { kind: "thinking_end", durationMs: 1_200 },
        { kind: "token", text: plannerPlan("web") },
      ],
    ]);

    expect(JSON.stringify(events)).not.toContain(thinkingCanary);
    expect(events.some((event) => event.type === "agent_thinking")).toBe(false);
    expect(events.filter((event) => event.type === "task_progress").map((event) => (event.type === "task_progress" ? event.stage : ""))).toEqual([
      "planning-requested",
      "planning-response-received",
      "plan-prepared",
      "implementation-preparing",
    ]);
  });

  it("reports designer progress before implementation begins", async () => {
    const events = await collect({ input: "build a dashboard", buildType: "app", hasGithubUrl: false }, [
      [{ kind: "token", text: plannerPlan("web", [{ personaKey: "designer", mission: "Set visual direction" }]) }],
      [{ kind: "token", text: "Use a compact neutral dashboard." }],
    ]);
    const stages = events.filter((event) => event.type === "task_progress").map((event) => (event.type === "task_progress" ? event.stage : ""));

    expect(stages).toEqual([
      "planning-requested",
      "planning-response-received",
      "plan-prepared",
      "design-requested",
      "design-response-received",
      "design-validated",
      "implementation-preparing",
    ]);
    expect(stages.indexOf("design-validated")).toBeLessThan(stages.indexOf("implementation-preparing"));
  });

  it("falls back to fallbackPlan when planner output is invalid", async () => {
    const req: OrchestratorRequest = {
      input: "agent please",
      buildType: "agent",
      hasGithubUrl: false,
    };
    const events = await collect(req, [[{ kind: "token", text: "this is not json at all" }]]);

    const planEvent = events.find((e) => e.type === "plan");
    expect(planEvent).toBeDefined();
    if (planEvent && planEvent.type === "plan") {
      expect(planEvent.fromPlanner).toBe(false);
      expect(planEvent.plan.productType).toBe("agent");
      // fallback for agent = planner-only
      expect(planEvent.plan.roster).toHaveLength(1);
      expect(planEvent.plan.roster[0]?.personaKey).toBe("planner");
    }
  });

  it("loops on clarify ask and feeds answers back", async () => {
    const askUser = vi.fn(async () => ({ q1: "chat tool" }));
    const askResponse = JSON.stringify({
      kind: "ask",
      reason: "Need detail",
      questions: [{ id: "q1", q: "Chat or web?", type: "choice", options: ["chat", "web"] }],
    });
    const req: OrchestratorRequest = {
      input: "build it",
      buildType: "agent",
      hasGithubUrl: false,
    };

    const events = await collect(req, [[{ kind: "token", text: askResponse }], [{ kind: "token", text: plannerPlan("agent") }]], askUser);

    expect(askUser).toHaveBeenCalledTimes(1);
    const askEvent = events.find((e) => e.type === "agent_question");
    expect(askEvent).toBeDefined();
    if (askEvent && askEvent.type === "agent_question") {
      expect(askEvent.questions).toHaveLength(1);
      expect(askEvent.questions[0]?.id).toBe("q1");
    }
    const planEvent = events.find((e) => e.type === "plan");
    expect(planEvent).toBeDefined();
    if (planEvent && planEvent.type === "plan") {
      expect(planEvent.fromPlanner).toBe(true);
    }
  });

  it("executes designer persona when the plan includes it", async () => {
    const req: OrchestratorRequest = {
      input: "build a dashboard",
      buildType: "app",
      hasGithubUrl: false,
    };

    const planJson = plannerPlan("web", [{ personaKey: "designer", mission: "Set visual direction" }]);

    const events = await collect(req, [[{ kind: "token", text: planJson }], [{ kind: "token", text: "Minimal monochrome direction." }]]);

    // designer should enter and speak
    const designerEnter = events.find((e) => e.type === "agent_enter" && e.agent.key === "designer");
    expect(designerEnter).toBeDefined();
    const designerSpeak = events.find((e) => e.type === "agent_speak" && e.agentKey === "designer");
    expect(designerSpeak).toBeDefined();
    if (designerSpeak && designerSpeak.type === "agent_speak") {
      expect(designerSpeak.content).toContain("monochrome");
    }
  });

  it("routes expanded capabilities through BuildGraph without extra paid persona calls", async () => {
    const req: OrchestratorRequest = {
      input: "build a full dashboard",
      buildType: "app",
      hasGithubUrl: false,
    };
    const planJson = plannerPlan("web", [
      { personaKey: "frontend", mission: "Build UI" },
      { personaKey: "designer", mission: "Set visual direction" },
      { personaKey: "backend-data", mission: "Build data" },
      { personaKey: "integrator", mission: "Connect surfaces" },
      { personaKey: "verifier", mission: "Verify gates" },
    ]);

    const onBuildGraph = vi.fn<(graph: StudioBuildGraph) => void>();
    const routeTrace: string[] = [];
    const onCapabilityRoute = vi.fn(async (node: StudioBuildGraph["nodes"][number], _graph: StudioBuildGraph) => {
      routeTrace.push(`start:${node.capabilityId}`);
      await Promise.resolve();
      routeTrace.push(`end:${node.capabilityId}`);
    });
    const onRunnerCall = vi.fn<(call: number) => void>();
    const events = await collect(req, [[{ kind: "token", text: planJson }], [{ kind: "token", text: "design artifact" }]], undefined, {
      onBuildGraph,
      onCapabilityRoute,
      onRunnerCall,
    });

    const enterOrder = events.filter((event) => event.type === "agent_enter").map((event) => (event.type === "agent_enter" ? event.agent.key : ""));
    expect(enterOrder).toEqual(["planner", "designer"]);
    expect(onRunnerCall).toHaveBeenCalledTimes(2);
    expect(onBuildGraph).toHaveBeenCalledTimes(1);
    expect(onCapabilityRoute.mock.calls.map(([node]) => node.capabilityId)).toEqual(["frontend", "backend-data", "integrator", "verifier"]);
    expect(routeTrace).toEqual([
      "start:frontend",
      "end:frontend",
      "start:backend-data",
      "end:backend-data",
      "start:integrator",
      "end:integrator",
      "start:verifier",
      "end:verifier",
    ]);
    expect(onBuildGraph.mock.calls[0]?.[0].nodes.map((node) => node.capabilityId)).toEqual([
      "planner",
      "frontend",
      "designer",
      "backend-data",
      "integrator",
      "verifier",
    ]);
    const planEvent = events.find((event) => event.type === "plan");
    expect(planEvent?.type === "plan" ? planEvent.plan.roster.map((step) => step.personaKey) : []).toEqual(["planner", "designer"]);
    const graphState = events.find((event) => event.type === "build_graph_state");
    expect(graphState?.type === "build_graph_state" ? graphState.checkpoint.status : null).toBe("awaiting_runtime");
    expect(events.some((event) => event.type === "error")).toBe(false);
  });

  it("completes the real graph runtime with authoritative snapshot diff and no extra model calls", async () => {
    const req: OrchestratorRequest = { input: "build a dashboard", buildType: "app", hasGithubUrl: false };
    const planJson = plannerPlan("web", [
      { personaKey: "designer", mission: "Design" },
      { personaKey: "frontend", mission: "Build UI" },
      { personaKey: "backend-data", mission: "Build data" },
      { personaKey: "integrator", mission: "Integrate" },
      { personaKey: "verifier", mission: "Verify" },
    ]);
    const before: WorkspaceSnapshot = {
      id: "before",
      capturedAt: "2026-08-15T00:00:00.000Z",
      files: [{ path: "src/app.ts", digest: "old", size: 3, text: "old" }],
    };
    const after: WorkspaceSnapshot = {
      id: "after",
      capturedAt: "2026-08-15T00:00:01.000Z",
      files: [{ path: "src/app.ts", digest: "new", size: 3, text: "new" }],
    };
    const snapshots = [before, after];
    const buildRuntime: StudioBuildRuntimeAdapter = {
      executionId: "orchestrator-success",
      checkpointStore: new SingleTurnStudioCheckpointStore(),
      captureWorkspace: vi.fn(async () => snapshots.shift() as WorkspaceSnapshot),
      executeCapability: vi.fn(async ({ node }: StudioCapabilityExecutionContext) => ({
        artifacts: node.outputArtifacts.map((contractId) => ({ contractId, version: 1, ref: `sandbox://${contractId}` })),
      })),
      evaluateGate: vi.fn(async ({ gate }: StudioGateEvaluationContext) => ({ status: "passed" as const, evidence: [`${gate} passed`] })),
    };
    const onRunnerCall = vi.fn<(call: number) => void>();
    const events: OrchestratorEvent[] = [];
    const runner = makeRunner([[{ kind: "token", text: planJson }], [{ kind: "token", text: "design" }]], onRunnerCall);
    for await (const event of orchestrate(req, {
      runner: runner as unknown as typeof import("@/llm/claude-cli").runClaude,
      buildRuntime,
    })) {
      events.push(event);
    }

    expect(onRunnerCall).toHaveBeenCalledTimes(2);
    expect(events.filter((event) => event.type === "agent_enter").map((event) => (event.type === "agent_enter" ? event.agent.key : ""))).toEqual([
      "planner",
      "designer",
    ]);
    const graphState = events.find((event) => event.type === "build_graph_state");
    expect(graphState?.type === "build_graph_state" ? graphState.checkpoint.status : null).toBe("completed");
    expect(graphState?.type === "build_graph_state" ? graphState.checkpoint.fileDiff : []).toEqual([
      { path: "src/app.ts", action: "Edited", additions: 1, deletions: 1, countsAvailable: true },
    ]);
    expect(events.some((event) => event.type === "error")).toBe(false);
  });

  it("emits a terminal error when a graph completion gate fails", async () => {
    const req: OrchestratorRequest = { input: "build a dashboard", buildType: "app", hasGithubUrl: false };
    const planJson = plannerPlan("web", [
      { personaKey: "frontend", mission: "Build UI" },
      { personaKey: "verifier", mission: "Verify" },
    ]);
    const buildRuntime: StudioBuildRuntimeAdapter = {
      executionId: "orchestrator-fail",
      checkpointStore: new SingleTurnStudioCheckpointStore(),
      captureWorkspace: vi.fn(async () => ({ id: "same", capturedAt: "2026-08-15T00:00:00.000Z", files: [] })),
      executeCapability: vi.fn(async ({ node }: StudioCapabilityExecutionContext) => ({
        artifacts: node.outputArtifacts.map((contractId) => ({ contractId, version: 1, ref: `sandbox://${contractId}` })),
      })),
      evaluateGate: vi.fn(async ({ gate }: StudioGateEvaluationContext) =>
        gate === "browser" ? { status: "failed" as const, evidence: ["Preview hydration failed"] } : { status: "passed" as const, evidence: [`${gate} passed`] }
      ),
    };
    const events: OrchestratorEvent[] = [];
    const runner = makeRunner([[{ kind: "token", text: planJson }]]);
    for await (const event of orchestrate(req, {
      runner: runner as unknown as typeof import("@/llm/claude-cli").runClaude,
      buildRuntime,
    })) {
      events.push(event);
    }

    const graphState = events.find((event) => event.type === "build_graph_state");
    expect(graphState?.type === "build_graph_state" ? graphState.checkpoint.status : null).toBe("failed");
    expect(events.at(-1)).toMatchObject({ type: "error", message: "browser gate failed" });
  });
});
