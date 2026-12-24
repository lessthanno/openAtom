import { describe, expect, it, vi } from "vitest";

import {
  SingleTurnStudioCheckpointStore,
  createAwaitingRuntimeCheckpoint,
  createStudioBuildGraph,
  type StudioBuildArtifact,
  type WorkspaceSnapshot,
} from "@atoms-demo/harness";
import { StudioBuildCancelledError, StudioBuildRuntimeService } from "@/modules/app/studio-build-runtime.service";

const before: WorkspaceSnapshot = {
  id: "workspace:before",
  capturedAt: "2026-08-15T00:00:00.000Z",
  files: [{ path: "app/page.tsx", digest: "old", size: 3, text: "old" }],
};
const after: WorkspaceSnapshot = {
  id: "workspace:after",
  capturedAt: "2026-08-15T00:01:00.000Z",
  files: [{ path: "app/page.tsx", digest: "new", size: 3, text: "new" }],
};

function graph() {
  return createStudioBuildGraph({
    intent: "build",
    productType: "web",
    changeMode: "create",
    roster: [
      { personaKey: "planner", mission: "plan" },
      { personaKey: "frontend", mission: "implement" },
    ],
    constraints: [],
    acceptanceCriteria: ["passes"],
    riskFlags: [],
  });
}

describe("StudioBuildRuntimeService", () => {
  it("upgrades a provisional recovery checkpoint after the planner returns", async () => {
    const provisionalGraph = graph();
    const plannedGraph = createStudioBuildGraph({
      intent: "planned build",
      productType: "web",
      changeMode: "create",
      roster: [
        { personaKey: "planner", mission: "plan" },
        { personaKey: "designer", mission: "design" },
        { personaKey: "frontend", mission: "implement" },
      ],
      constraints: [],
      acceptanceCriteria: ["passes"],
      riskFlags: [],
    });
    const provisional = {
      ...createAwaitingRuntimeCheckpoint(provisionalGraph, "exec_recovery", []),
      beforeSnapshotId: before.id,
      beforeSnapshot: before,
    };
    const planned = createAwaitingRuntimeCheckpoint(plannedGraph, "exec_recovery", []);
    const executions = {
      loadCheckpoint: vi.fn().mockResolvedValue(provisional),
      saveCheckpoint: vi.fn(),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    const result = await service.prepare("build_1", planned, before);

    expect(result.revision).toBe(2);
    expect(result.beforeSnapshot).toEqual(before);
    expect(result.nodeStates.map((node) => node.nodeId)).toEqual(planned.nodeStates.map((node) => node.nodeId));
    expect(executions.saveCheckpoint).toHaveBeenCalledWith("build_1", expect.objectContaining({ revision: 2, beforeSnapshotId: before.id }));
  });

  it("routes all runtime nodes through one deterministic adapter without model calls", async () => {
    const buildGraph = graph();
    const seedArtifacts: StudioBuildArtifact[] = [{ contractId: "studio-build-plan-v3", version: 1, producerNodeId: "studio:planner", ref: "turn://plan" }];
    const store = new SingleTurnStudioCheckpointStore();
    await store.save({
      ...createAwaitingRuntimeCheckpoint(buildGraph, "exec_1", seedArtifacts),
      beforeSnapshotId: before.id,
      beforeSnapshot: before,
    });
    const executions = {
      ensureExecution: vi.fn(),
      claimLease: vi.fn().mockResolvedValue(true),
      releaseLease: vi.fn(),
      checkpointStore: vi.fn(() => store),
      loadCheckpoint: vi.fn(),
    };
    const lock = { runWithLock: vi.fn(async (_key, _options, fn) => ({ ran: true, result: await fn() })) };
    const service = new StudioBuildRuntimeService(executions as never, lock as never);
    const captureWorkspace = vi.fn().mockResolvedValue(after);
    const evaluateGate = vi.fn(async ({ gate }: { gate: string }) => ({ status: "passed" as const, evidence: [`${gate} command exited 0`] }));

    const result = await service.execute({
      executionId: "exec_1",
      buildSessionId: "build_1",
      graph: buildGraph,
      sandboxId: "sbx_1",
      workDir: "/home/user/app",
      captureWorkspace,
      evaluateGate,
    });

    expect(result.status).toBe("completed");
    expect(result.artifacts.find((artifact) => artifact.contractId === "studio.frontend-artifact.v1")?.ref).toContain("e2b://sbx_1");
    expect(result.fileDiff).toHaveLength(1);
    expect(captureWorkspace).toHaveBeenCalledTimes(1);
    expect(evaluateGate).toHaveBeenCalledTimes(2);
    expect(executions.claimLease).toHaveBeenCalledTimes(1);
    expect(executions.releaseLease).toHaveBeenCalledTimes(1);
  });

  it("recovers a sandbox lifecycle failure before Harness can terminalize the active gate", async () => {
    const buildGraph = graph();
    const seedArtifacts: StudioBuildArtifact[] = [{ contractId: "studio-build-plan-v3", version: 1, producerNodeId: "studio:planner", ref: "turn://plan" }];
    const store = new SingleTurnStudioCheckpointStore();
    await store.save({
      ...createAwaitingRuntimeCheckpoint(buildGraph, "exec_1", seedArtifacts),
      beforeSnapshotId: before.id,
      beforeSnapshot: before,
    });
    const executions = {
      ensureExecution: vi.fn(),
      claimLease: vi.fn().mockResolvedValue(true),
      releaseLease: vi.fn(),
      checkpointStore: vi.fn(() => store),
      loadCheckpoint: vi.fn(),
    };
    const lock = { runWithLock: vi.fn(async (_key, _options, fn) => ({ ran: true, result: await fn() })) };
    const service = new StudioBuildRuntimeService(executions as never, lock as never);
    const recoverSandbox = vi.fn().mockResolvedValue(undefined);
    const evaluateGate = vi
      .fn()
      .mockRejectedValueOnce(new Error("SandboxNotFoundError: sandbox was reaped"))
      .mockResolvedValue({ status: "passed" as const, evidence: ["gate passed after restore"] });

    const result = await service.execute({
      executionId: "exec_1",
      buildSessionId: "build_1",
      graph: buildGraph,
      sandboxId: "sbx_1",
      workDir: "/home/user/app",
      captureWorkspace: vi.fn().mockResolvedValue(after),
      evaluateGate,
      recoverSandbox,
      maxSandboxRecoveries: 1,
    });

    expect(result.status).toBe("completed");
    expect(recoverSandbox).toHaveBeenCalledTimes(1);
    expect(evaluateGate).toHaveBeenCalledTimes(3);
  });

  it("does not repeat an implementation whose durable status is still in flight without a snapshot", async () => {
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValue("IMPLEMENTING"),
      loadCheckpoint: vi.fn().mockResolvedValue(createAwaitingRuntimeCheckpoint(graph(), "exec_1", [])),
      transitionStatus: vi.fn(),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.beginImplementation("exec_1")).resolves.toBe("unsafe-in-flight");
    expect(executions.transitionStatus).not.toHaveBeenCalled();
  });

  it("resumes verification when an interrupted implementation already checkpointed source", async () => {
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValueOnce("IMPLEMENTING").mockResolvedValue("IMPLEMENTED"),
      loadCheckpoint: vi.fn().mockResolvedValue({
        ...createAwaitingRuntimeCheckpoint(graph(), "exec_1", []),
        afterSnapshot: after,
        afterSnapshotId: after.id,
      }),
      transitionStatus: vi.fn().mockResolvedValue(true),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.beginImplementation("exec_1")).resolves.toBe("resume-after-implementation");
    expect(executions.transitionStatus).toHaveBeenCalledWith("exec_1", ["IMPLEMENTING"], "IMPLEMENTED");
  });

  it("durably checkpoints generated source immediately after implementation", async () => {
    const checkpoint = {
      ...createAwaitingRuntimeCheckpoint(graph(), "exec_1", []),
      beforeSnapshotId: before.id,
      beforeSnapshot: before,
      revision: 3,
    };
    const executions = {
      loadCheckpoint: vi.fn().mockResolvedValue(checkpoint),
      saveImplementationSnapshot: vi.fn().mockResolvedValue(true),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.checkpointImplementation("exec_1", "build_1", after)).resolves.toMatchObject({
      revision: 4,
      afterSnapshotId: after.id,
      afterSnapshot: after,
      fileDiff: [{ path: "app/page.tsx", action: "Edited" }],
    });

    expect(executions.saveImplementationSnapshot).toHaveBeenCalledWith("build_1", expect.objectContaining({ revision: 4, afterSnapshotId: after.id }));
  });

  it("treats a durably cancelled execution as terminal", async () => {
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValue("CANCELLED"),
      transitionStatus: vi.fn(),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.beginImplementation("exec_1")).resolves.toBe("terminal");
    expect(executions.transitionStatus).not.toHaveBeenCalled();
  });

  it.each([
    ["COMPLETED", null],
    ["DELIVERED", "completed"],
    ["FAILED", "failed"],
    ["CANCELLED", "cancelled"],
  ] as const)("projects durable %s execution status to the %s public turn outcome", async (executionStatus, expectedOutcome) => {
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValue(executionStatus),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.getTerminalOutcome("exec_1")).resolves.toBe(expectedOutcome);
  });

  it("resumes finalization after a verified graph without claiming a saved version", async () => {
    const executions = { getExecutionStatus: vi.fn().mockResolvedValue("COMPLETED") };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);
    await expect(service.beginImplementation("exec_1")).resolves.toBe("resume-after-implementation");
  });

  it("does not invent a terminal outcome for an active execution", async () => {
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValue("IMPLEMENTING"),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.getTerminalOutcome("exec_1")).resolves.toBeNull();
  });

  it("persists cancellation as a distinct terminal execution status", async () => {
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValue("IMPLEMENTING"),
      loadCheckpoint: vi.fn().mockResolvedValue(createAwaitingRuntimeCheckpoint(graph(), "exec_1", [])),
      saveCancellation: vi.fn().mockResolvedValue(true),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.cancel("exec_1", "build_1", after)).resolves.toMatchObject({ disposition: "cancelled" });

    expect(executions.saveCancellation).toHaveBeenCalledWith(
      "build_1",
      expect.objectContaining({ status: "failed", error: { code: "implementation-cancelled", message: "The Studio build was cancelled before completion." } })
    );
  });

  it("lets cancellation replace a gate-completed checkpoint before delivery finalization", async () => {
    const completed = {
      ...createAwaitingRuntimeCheckpoint(graph(), "exec_1", []),
      status: "completed" as const,
      revision: 4,
    };
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValue("COMPLETED"),
      loadCheckpoint: vi.fn().mockResolvedValue(completed),
      saveCancellation: vi.fn().mockResolvedValue(true),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.cancel("exec_1", "build_1")).resolves.toMatchObject({ disposition: "cancelled" });

    expect(executions.saveCancellation).toHaveBeenCalledWith(
      "build_1",
      expect.objectContaining({ status: "failed", revision: 5, error: expect.objectContaining({ code: "implementation-cancelled" }) })
    );
  });

  it("reports finalization ownership when completion wins the cancellation CAS", async () => {
    const executions = {
      getExecutionStatus: vi.fn().mockResolvedValue("COMPLETED"),
      loadCheckpoint: vi.fn().mockResolvedValue({
        ...createAwaitingRuntimeCheckpoint(graph(), "exec_1", []),
        status: "completed" as const,
        revision: 4,
      }),
      saveCancellation: vi.fn().mockResolvedValue(false),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.cancel("exec_1", "build_1")).resolves.toEqual({ disposition: "finalization-owned" });
  });

  it("uses an atomic COMPLETED to FINALIZING claim as the finalization ownership point", async () => {
    const executions = {
      transitionStatus: vi.fn().mockResolvedValue(true),
      getExecutionStatus: vi.fn(),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.claimFinalization("exec_1")).resolves.toBe("claimed");
    expect(executions.transitionStatus).toHaveBeenCalledWith("exec_1", ["COMPLETED"], "FINALIZING");
  });

  it("reports cancellation when Stop wins before the finalization claim", async () => {
    const executions = {
      transitionStatus: vi.fn().mockResolvedValue(false),
      getExecutionStatus: vi.fn().mockResolvedValue("CANCELLED"),
    };
    const service = new StudioBuildRuntimeService(executions as never, {} as never);

    await expect(service.claimFinalization("exec_1")).resolves.toBe("cancelled");
  });

  it("stops before executing runtime capabilities when cancellation is already requested", async () => {
    const executions = {
      ensureExecution: vi.fn(),
      claimLease: vi.fn().mockResolvedValue(true),
      releaseLease: vi.fn(),
      checkpointStore: vi.fn(() => new SingleTurnStudioCheckpointStore()),
      loadCheckpoint: vi.fn(),
    };
    const lock = { runWithLock: vi.fn(async (_key, _options, fn) => ({ ran: true, result: await fn() })) };
    const service = new StudioBuildRuntimeService(executions as never, lock as never);
    const evaluateGate = vi.fn();

    await expect(
      service.execute({
        executionId: "exec_1",
        buildSessionId: "build_1",
        graph: graph(),
        sandboxId: "sbx_1",
        workDir: "/home/user/app",
        captureWorkspace: vi.fn(),
        evaluateGate,
        isCancellationRequested: vi.fn().mockResolvedValue(true),
      })
    ).rejects.toBeInstanceOf(StudioBuildCancelledError);
    expect(evaluateGate).not.toHaveBeenCalled();
    expect(executions.releaseLease).toHaveBeenCalledTimes(1);
  });
});
