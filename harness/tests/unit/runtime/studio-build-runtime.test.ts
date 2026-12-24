import { describe, expect, it, vi } from "vitest";

import { createStudioBuildGraph, topologicallySortStudioBuildGraph, type StudioBuildGraph } from "@/builder/build-graph";
import { parseBuildPlan } from "@/builder/build-plan";
import {
  SingleTurnStudioCheckpointStore,
  createAwaitingRuntimeCheckpoint,
  diffWorkspaceSnapshots,
  executeStudioBuildGraph,
  type StudioBuildArtifact,
  type StudioBuildCheckpoint,
  type StudioBuildRuntimeAdapter,
  type StudioCapabilityExecutionContext,
  type StudioCheckpointStore,
  type StudioGateEvaluationContext,
  type WorkspaceSnapshot,
} from "@/runtime/studio-build-runtime";

function fullGraph(): StudioBuildGraph {
  return graphFor(["planner", "designer", "frontend", "backend-data", "integrator", "verifier"]);
}

function graphFor(capabilities: Array<"planner" | "designer" | "frontend" | "backend-data" | "integrator" | "verifier">): StudioBuildGraph {
  const plan = parseBuildPlan(
    JSON.stringify({
      intent: "Build a dashboard",
      productType: "web",
      roster: capabilities.map((personaKey) => ({ personaKey, mission: `Run ${personaKey}` })),
    })
  );
  if (!plan) throw new Error("invalid test plan");
  return createStudioBuildGraph(plan);
}

function seedArtifacts(graph: StudioBuildGraph): StudioBuildArtifact[] {
  return graph.nodes
    .filter((node) => node.capabilityId === "planner" || node.capabilityId === "designer")
    .flatMap((node) =>
      node.outputArtifacts.map((contractId) => ({
        contractId,
        version: 1,
        producerNodeId: node.id,
        ref: `turn://test/${contractId}`,
      }))
    );
}

function snapshot(id: string, files: WorkspaceSnapshot["files"]): WorkspaceSnapshot {
  return { id, capturedAt: "2026-08-15T00:00:00.000Z", files };
}

class RecordingCheckpointStore implements StudioCheckpointStore {
  saved: StudioBuildCheckpoint[] = [];

  constructor(private readonly initial: StudioBuildCheckpoint | null = null) {}

  async load(): Promise<StudioBuildCheckpoint | null> {
    return this.saved.at(-1) ?? this.initial;
  }

  async save(checkpoint: StudioBuildCheckpoint): Promise<void> {
    this.saved.push(structuredClone(checkpoint));
  }
}

describe("executeStudioBuildGraph", () => {
  it("materializes artifacts, derives the final diff from snapshots, and passes gates serially", async () => {
    const graph = fullGraph();
    const before = snapshot("before", [
      { path: "src/app.ts", digest: "old", size: 14, text: "one\ntwo\nthree" },
      { path: "src/removed.ts", digest: "removed", size: 3, text: "old" },
      { path: "public/logo.png", digest: "binary-old", size: 10 },
    ]);
    const after = snapshot("after", [
      { path: "src/app.ts", digest: "new", size: 18, text: "one\ntwo changed\nthree\nfour" },
      { path: "src/new.ts", digest: "added", size: 3, text: "new" },
      { path: "public/logo.png", digest: "binary-new", size: 12 },
    ]);
    const snapshots = [before, after];
    const store = new RecordingCheckpointStore();
    const capabilityOrder: string[] = [];
    const gateOrder: string[] = [];
    const adapter: StudioBuildRuntimeAdapter = {
      executionId: "build-success",
      checkpointStore: store,
      captureWorkspace: vi.fn(async () => snapshots.shift() as WorkspaceSnapshot),
      executeCapability: vi.fn(async ({ node }: StudioCapabilityExecutionContext) => {
        capabilityOrder.push(node.capabilityId);
        return {
          artifacts: node.outputArtifacts.map((contractId) => ({
            contractId,
            version: 1,
            ref: `sandbox://build-success/${contractId}`,
          })),
        };
      }),
      evaluateGate: vi.fn(async ({ gate }: StudioGateEvaluationContext) => {
        gateOrder.push(gate);
        return { status: "passed" as const, evidence: [`${gate} command passed`] };
      }),
      now: () => "2026-08-15T00:00:00.000Z",
    };

    const result = await executeStudioBuildGraph(graph, adapter, { seedArtifacts: seedArtifacts(graph) });

    expect(result.status).toBe("completed");
    expect(capabilityOrder).toEqual(["frontend", "backend-data", "integrator", "verifier"]);
    expect(gateOrder).toEqual(["code", "database", "browser", "deploy"]);
    expect(result.gates.filter((gate) => gate.required).every((gate) => gate.status === "passed")).toBe(true);
    expect(result.fileDiff).toEqual([
      { path: "public/logo.png", action: "Edited", additions: 0, deletions: 0, countsAvailable: false },
      { path: "src/app.ts", action: "Edited", additions: 2, deletions: 1, countsAvailable: true },
      { path: "src/new.ts", action: "Added", additions: 1, deletions: 0, countsAvailable: true },
      { path: "src/removed.ts", action: "Deleted", additions: 0, deletions: 1, countsAvailable: true },
    ]);
    expect(result.beforeSnapshotId).toBe("before");
    expect(result.afterSnapshotId).toBe("after");
    expect(store.saved.length).toBeGreaterThan(10);
    expect(store.saved.at(-1)?.status).toBe("completed");
  });

  it("fails closed when a required gate fails and blocks later gates", async () => {
    const graph = fullGraph();
    const store = new SingleTurnStudioCheckpointStore();
    const adapter: StudioBuildRuntimeAdapter = {
      executionId: "build-gate-fail",
      checkpointStore: store,
      captureWorkspace: vi.fn(async () => snapshot("same", [])),
      executeCapability: vi.fn(async ({ node }: StudioCapabilityExecutionContext) => ({
        artifacts: node.outputArtifacts.map((contractId) => ({ contractId, version: 1, ref: `sandbox://${contractId}` })),
      })),
      evaluateGate: vi.fn(async ({ gate }: StudioGateEvaluationContext) =>
        gate === "database"
          ? { status: "failed" as const, evidence: ["migration dry-run failed"] }
          : { status: "passed" as const, evidence: [`${gate} passed`] }
      ),
    };

    const result = await executeStudioBuildGraph(graph, adapter, { seedArtifacts: seedArtifacts(graph) });

    expect(result.status).toBe("failed");
    expect(result.error).toMatchObject({ code: "completion-gate-failed", gate: "database" });
    expect(result.gates.find((gate) => gate.gate === "code")?.status).toBe("passed");
    expect(result.gates.find((gate) => gate.gate === "database")?.status).toBe("failed");
    expect(result.gates.find((gate) => gate.gate === "browser")?.status).toBe("blocked");
    expect(result.gates.find((gate) => gate.gate === "deploy")?.status).toBe("blocked");
  });

  it("rethrows an owner-declared cancellation instead of persisting it as a failed gate", async () => {
    const graph = graphFor(["planner", "frontend"]);
    const store = new RecordingCheckpointStore();
    const cancellation = new Error("cancelled by owner");
    cancellation.name = "StudioBuildCancelledError";
    const adapter: StudioBuildRuntimeAdapter = {
      executionId: "build-cancelled-during-gate",
      checkpointStore: store,
      captureWorkspace: vi.fn(async () => snapshot("same", [])),
      executeCapability: vi.fn(async ({ node }: StudioCapabilityExecutionContext) => ({
        artifacts: node.outputArtifacts.map((contractId) => ({ contractId, version: 1, ref: `sandbox://${contractId}` })),
      })),
      evaluateGate: vi.fn(async () => {
        throw cancellation;
      }),
      isInterruptionError: (error) => error === cancellation,
    };

    await expect(executeStudioBuildGraph(graph, adapter, { seedArtifacts: seedArtifacts(graph) })).rejects.toBe(cancellation);
    expect(store.saved.at(-1)?.status).not.toBe("failed");
    expect(store.saved.at(-1)?.error).toBeUndefined();
  });

  it("marks gates outside the selected artifact contracts not applicable", async () => {
    const graph = graphFor(["planner", "frontend"]);
    const adapter: StudioBuildRuntimeAdapter = {
      executionId: "build-gate-scope",
      checkpointStore: new SingleTurnStudioCheckpointStore(),
      captureWorkspace: vi.fn(async () => snapshot("same", [])),
      executeCapability: vi.fn(async ({ node }: StudioCapabilityExecutionContext) => ({
        artifacts: node.outputArtifacts.map((contractId) => ({ contractId, version: 1, ref: `sandbox://${contractId}` })),
      })),
      evaluateGate: vi.fn(async ({ gate }: StudioGateEvaluationContext) => ({ status: "passed" as const, evidence: [`${gate} passed`] })),
    };

    const result = await executeStudioBuildGraph(graph, adapter, { seedArtifacts: seedArtifacts(graph) });

    expect(result.status).toBe("completed");
    expect(result.gates.map(({ gate, required, status }) => ({ gate, required, status }))).toEqual([
      { gate: "code", required: true, status: "passed" },
      { gate: "database", required: false, status: "not_applicable" },
      { gate: "browser", required: true, status: "passed" },
      { gate: "deploy", required: false, status: "not_applicable" },
    ]);
  });

  it("fails when a capability does not materialize its artifact contract and still captures its diff", async () => {
    const graph = fullGraph();
    const snapshots = [
      snapshot("before", [{ path: "src/app.ts", digest: "old", size: 3, text: "old" }]),
      snapshot("after", [{ path: "src/app.ts", digest: "new", size: 3, text: "new" }]),
    ];
    const adapter: StudioBuildRuntimeAdapter = {
      executionId: "build-artifact-fail",
      checkpointStore: new SingleTurnStudioCheckpointStore(),
      captureWorkspace: vi.fn(async () => snapshots.shift() as WorkspaceSnapshot),
      executeCapability: vi.fn(async () => ({ artifacts: [] })),
      evaluateGate: vi.fn(),
    };

    const result = await executeStudioBuildGraph(graph, adapter, { seedArtifacts: seedArtifacts(graph) });

    expect(result.status).toBe("failed");
    expect(result.error).toMatchObject({ code: "capability-execution-failed", nodeId: "studio:frontend" });
    expect(result.fileDiff).toEqual([{ path: "src/app.ts", action: "Edited", additions: 1, deletions: 1, countsAvailable: true }]);
    expect(result.nodeStates.find((node) => node.nodeId === "studio:frontend")?.status).toBe("failed");
    expect(result.nodeStates.find((node) => node.nodeId === "studio:backend-data")?.status).toBe("blocked");
    expect(result.gates.filter((gate) => gate.required).every((gate) => gate.status === "blocked")).toBe(true);
  });

  it("returns a terminal checkpoint idempotently without executing side effects again", async () => {
    const graph = fullGraph();
    const store = new SingleTurnStudioCheckpointStore();
    const adapter: StudioBuildRuntimeAdapter = {
      executionId: "build-idempotent",
      checkpointStore: store,
      captureWorkspace: vi.fn(async () => snapshot("same", [])),
      executeCapability: vi.fn(async ({ node }: StudioCapabilityExecutionContext) => ({
        artifacts: node.outputArtifacts.map((contractId) => ({ contractId, version: 1, ref: `sandbox://${contractId}` })),
      })),
      evaluateGate: vi.fn(async ({ gate }: StudioGateEvaluationContext) => ({ status: "passed" as const, evidence: [`${gate} passed`] })),
    };
    const first = await executeStudioBuildGraph(graph, adapter, { seedArtifacts: seedArtifacts(graph) });
    vi.mocked(adapter.captureWorkspace).mockClear();
    vi.mocked(adapter.executeCapability).mockClear();

    const second = await executeStudioBuildGraph(graph, adapter, { seedArtifacts: seedArtifacts(graph) });

    expect(second).toEqual(first);
    expect(adapter.captureWorkspace).not.toHaveBeenCalled();
    expect(adapter.executeCapability).not.toHaveBeenCalled();
  });

  it("resumes a durable awaiting checkpoint using its persisted before snapshot", async () => {
    const graph = graphFor(["planner", "frontend"]);
    const before = snapshot("before", [{ path: "app/page.tsx", digest: "old", size: 3, text: "old" }]);
    const awaiting: StudioBuildCheckpoint = {
      ...createAwaitingRuntimeCheckpoint(graph, "build-resume", seedArtifacts(graph)),
      beforeSnapshotId: before.id,
      beforeSnapshot: before,
    };
    const store = new RecordingCheckpointStore(awaiting);
    const captureWorkspace = vi.fn(async () => snapshot("after", [{ path: "app/page.tsx", digest: "new", size: 3, text: "new" }]));
    const executeCapability = vi.fn(async ({ node }: StudioCapabilityExecutionContext) => ({
      artifacts: node.outputArtifacts.map((contractId) => ({ contractId, version: 1 as const, ref: `e2b://${contractId}` })),
    }));
    const result = await executeStudioBuildGraph(graph, {
      executionId: "build-resume",
      checkpointStore: store,
      captureWorkspace,
      executeCapability,
      evaluateGate: vi.fn(async ({ gate }: StudioGateEvaluationContext) => ({ status: "passed" as const, evidence: [`${gate} passed`] })),
    });

    expect(result.status).toBe("completed");
    expect(captureWorkspace).toHaveBeenCalledTimes(1);
    expect(executeCapability).toHaveBeenCalledTimes(1);
    expect(result.fileDiff).toEqual([{ path: "app/page.tsx", action: "Edited", additions: 1, deletions: 1, countsAvailable: true }]);
  });

  it("fails closed instead of repeating a capability with an unknown in-flight outcome", async () => {
    const graph = graphFor(["planner", "frontend"]);
    const before = snapshot("before", []);
    const checkpoint: StudioBuildCheckpoint = {
      ...createAwaitingRuntimeCheckpoint(graph, "build-unknown", seedArtifacts(graph)),
      status: "running",
      beforeSnapshotId: before.id,
      beforeSnapshot: before,
      nodeStates: createAwaitingRuntimeCheckpoint(graph, "build-unknown", seedArtifacts(graph)).nodeStates.map((node) =>
        node.nodeId === "studio:frontend" ? { ...node, status: "running" as const } : node
      ),
    };
    const executeCapability = vi.fn();
    const result = await executeStudioBuildGraph(graph, {
      executionId: "build-unknown",
      checkpointStore: new RecordingCheckpointStore(checkpoint),
      captureWorkspace: vi.fn(),
      executeCapability,
      evaluateGate: vi.fn(),
    });

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("checkpoint-capability-outcome-unknown");
    expect(executeCapability).not.toHaveBeenCalled();
  });
});

describe("diffWorkspaceSnapshots", () => {
  it("rejects traversal and duplicate snapshot paths", () => {
    const valid = snapshot("valid", []);
    expect(() => diffWorkspaceSnapshots(valid, snapshot("bad", [{ path: "../secret", digest: "x", size: 1 }]))).toThrow(/traversal-free/);
    expect(() =>
      diffWorkspaceSnapshots(
        valid,
        snapshot("duplicate", [
          { path: "a.ts", digest: "1", size: 1 },
          { path: "a.ts", digest: "2", size: 1 },
        ])
      )
    ).toThrow(/unique/);
  });

  it("does not depend on graph node order when calculating a snapshot diff", () => {
    const graph = fullGraph();
    expect(topologicallySortStudioBuildGraph(graph)).toHaveLength(6);
    expect(diffWorkspaceSnapshots(snapshot("a", []), snapshot("b", []))).toEqual([]);
  });
});
