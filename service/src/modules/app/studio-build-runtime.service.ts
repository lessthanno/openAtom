import type { ScopedCheckpoint } from "./turn/recovery-scope";
import { Injectable } from "@nestjs/common";
import {
  CAPABILITY_MANIFESTS,
  diffWorkspaceSnapshots,
  executeStudioBuildGraph,
  type StudioBuildCheckpoint,
  type StudioBuildGraph,
  type StudioBuildRuntimeAdapter,
  type StudioGateEvaluation,
  type StudioGateEvaluationContext,
  type WorkspaceSnapshot,
} from "@atoms-demo/harness";
import { randomUUID } from "node:crypto";

import { StudioBuildExecutionRepository } from "./studio-build-execution.repository";
import { runWithStudioSandboxRecovery } from "./studio-sandbox-recovery";

const EXECUTION_LEASE_TTL_MS = 10 * 60_000;

export interface ExecuteServiceStudioBuildInput {
  executionId: string;
  buildSessionId: string;
  graph: StudioBuildGraph;
  sandboxId: string;
  workDir: string;
  captureWorkspace: () => Promise<WorkspaceSnapshot>;
  evaluateGate: (context: StudioGateEvaluationContext) => Promise<StudioGateEvaluation>;
  recoverSandbox?: (error: unknown, recoveryAttempt: number) => void | Promise<void>;
  maxSandboxRecoveries?: number;
  isCancellationRequested?: () => Promise<boolean>;
  onCheckpoint?: (checkpoint: StudioBuildCheckpoint) => void | Promise<void>;
}

export class StudioBuildCancelledError extends Error {
  constructor() {
    super("Studio build execution was cancelled");
    this.name = "StudioBuildCancelledError";
  }
}

export type StudioBuildCancellationDisposition =
  { disposition: "cancelled"; checkpoint: StudioBuildCheckpoint | null } | { disposition: "finalization-owned" } | { disposition: "missing" };

export type StudioBuildTerminalOutcome = "completed" | "failed" | "cancelled";

@Injectable()
export class StudioBuildRuntimeService {
  constructor(private readonly executions: StudioBuildExecutionRepository) {}

  async prepare(buildSessionId: string, checkpoint: ScopedCheckpoint, beforeSnapshot: WorkspaceSnapshot): Promise<StudioBuildCheckpoint> {
    const existing = await this.executions.loadCheckpoint(checkpoint.executionId);
    if (existing) {
      if (existing.status !== "awaiting_runtime") return existing;
      const samePlan =
        JSON.stringify({ nodeStates: existing.nodeStates, artifacts: existing.artifacts, gates: existing.gates }) ===
        JSON.stringify({ nodeStates: checkpoint.nodeStates, artifacts: checkpoint.artifacts, gates: checkpoint.gates });
      const priorScope = (existing as ScopedCheckpoint).studioScope;
      if (samePlan && (!checkpoint.studioScope || JSON.stringify(checkpoint.studioScope) === JSON.stringify(priorScope))) return existing;
      // Saving a replacement graph must not reset an existing paid lease.
      if ((priorScope || checkpoint.studioScope) && await this.executions.getExecutionStatus(checkpoint.executionId) !== "AWAITING_RUNTIME") return existing;
      const upgraded: ScopedCheckpoint = {
        ...checkpoint,
        ...(priorScope && !checkpoint.studioScope ? { studioScope: priorScope } : {}),
        revision: existing.revision + 1,
        updatedAt: new Date().toISOString(),
        beforeSnapshotId: existing.beforeSnapshotId ?? beforeSnapshot.id,
        beforeSnapshot: existing.beforeSnapshot ?? beforeSnapshot,
      };
      await this.executions.saveCheckpoint(buildSessionId, upgraded);
      return upgraded;
    }
    const prepared: StudioBuildCheckpoint = {
      ...checkpoint,
      revision: Math.max(1, checkpoint.revision),
      beforeSnapshotId: beforeSnapshot.id,
      beforeSnapshot,
    };
    await this.executions.saveCheckpoint(buildSessionId, prepared);
    return prepared;
  }

  async beginImplementation(executionId: string): Promise<"run" | "resume-after-implementation" | "terminal" | "unsafe-in-flight"> {
    const status = await this.executions.getExecutionStatus(executionId);
    if (status === "COMPLETED") return "resume-after-implementation";
    if (status === "DELIVERED" || status === "FAILED" || status === "CANCELLED") return "terminal";
    if (status === "IMPLEMENTED") return "resume-after-implementation";
    if (status === "IMPLEMENTING") {
      const checkpoint = await this.executions.loadCheckpoint(executionId);
      if (checkpoint?.afterSnapshot) {
        if (await this.executions.transitionStatus(executionId, ["IMPLEMENTING"], "IMPLEMENTED")) return "resume-after-implementation";
        const raced = await this.executions.getExecutionStatus(executionId);
        if (raced === "IMPLEMENTED") return "resume-after-implementation";
        if (raced === "COMPLETED") return "resume-after-implementation";
        if (raced === "DELIVERED" || raced === "FAILED" || raced === "CANCELLED") return "terminal";
      }
      return "unsafe-in-flight";
    }
    if (await this.executions.transitionStatus(executionId, ["AWAITING_RUNTIME"], "IMPLEMENTING")) return "run";
    const raced = await this.executions.getExecutionStatus(executionId);
    if (raced === "IMPLEMENTED") return "resume-after-implementation";
    if (raced === "COMPLETED") return "resume-after-implementation";
    if (raced === "DELIVERED" || raced === "FAILED" || raced === "CANCELLED") return "terminal";
    return "unsafe-in-flight";
  }

  async getTerminalOutcome(executionId: string): Promise<StudioBuildTerminalOutcome | null> {
    const status = await this.executions.getExecutionStatus(executionId);
    // COMPLETED is a graph checkpoint. DELIVERED follows archive persistence.
    if (status === "DELIVERED") return "completed";
    if (status === "FAILED") return "failed";
    if (status === "CANCELLED") return "cancelled";
    return null;
  }

  async completeImplementation(executionId: string): Promise<void> {
    if (!(await this.executions.transitionStatus(executionId, ["IMPLEMENTING"], "IMPLEMENTED"))) {
      throw new Error(`Studio implementation completion CAS failed for ${executionId}`);
    }
  }

  async checkpointImplementation(executionId: string, buildSessionId: string, afterSnapshot: WorkspaceSnapshot): Promise<StudioBuildCheckpoint> {
    const existing = await this.executions.loadCheckpoint(executionId);
    if (!existing) throw new Error(`Studio build checkpoint ${executionId} does not exist`);
    const checkpoint: StudioBuildCheckpoint = {
      ...existing,
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
      afterSnapshotId: afterSnapshot.id,
      afterSnapshot,
      fileDiff: existing.beforeSnapshot ? diffWorkspaceSnapshots(existing.beforeSnapshot, afterSnapshot) : [],
    };
    await this.executions.saveImplementationSnapshot(buildSessionId, checkpoint);
    return checkpoint;
  }

  async claimFinalization(executionId: string): Promise<"claimed" | "cancelled" | "unavailable"> {
    if (await this.executions.transitionStatus(executionId, ["COMPLETED"], "FINALIZING")) return "claimed";
    return (await this.executions.getExecutionStatus(executionId)) === "CANCELLED" ? "cancelled" : "unavailable";
  }

  async completeFinalization(executionId: string): Promise<void> {
    if (!(await this.executions.transitionStatus(executionId, ["FINALIZING"], "DELIVERED"))) {
      throw new Error(`Studio delivery finalization CAS failed for ${executionId}`);
    }
  }

  async releaseFinalization(executionId: string): Promise<void> {
    await this.executions.transitionStatus(executionId, ["FINALIZING"], "FAILED");
  }

  async execute(input: ExecuteServiceStudioBuildInput): Promise<StudioBuildCheckpoint> {
    await this.executions.ensureExecution(input.executionId, input.buildSessionId);
    const owner = `service:${process.pid}:${randomUUID()}`;
    // The row lease is the single owner of an execution, across processes too.
    if (!(await this.executions.claimLease(input.executionId, owner, EXECUTION_LEASE_TTL_MS))) {
      const existing = await this.executions.loadCheckpoint(input.executionId);
      if (existing?.status === "completed" || existing?.status === "failed") return existing;
      throw new Error(`Studio build execution ${input.executionId} is already active on another worker`);
    }
    try {
      const assertNotCancelled = async (): Promise<void> => {
        if (await input.isCancellationRequested?.()) throw new StudioBuildCancelledError();
      };
      const runSandboxOperation = <T>(operation: () => Promise<T>) =>
        runWithStudioSandboxRecovery({
          operation,
          recover: input.recoverSandbox ?? (() => undefined),
          maxRecoveries: input.recoverSandbox ? Math.max(0, input.maxSandboxRecoveries ?? 1) : 0,
        });
      await assertNotCancelled();
      const adapter: StudioBuildRuntimeAdapter = {
        executionId: input.executionId,
        checkpointStore: this.executions.checkpointStore(input.executionId, input.buildSessionId),
        captureWorkspace: async () => {
          await assertNotCancelled();
          const snapshot = await runSandboxOperation(input.captureWorkspace);
          await assertNotCancelled();
          return snapshot;
        },
        executeCapability: async ({ node }) => {
          await assertNotCancelled();
          if (CAPABILITY_MANIFESTS[node.capabilityId].executor !== "studio-runtime") {
            throw new Error(`Service adapter cannot execute paid persona capability ${node.capabilityId}`);
          }
          return {
            artifacts: node.outputArtifacts.map((contractId) => ({
              contractId,
              version: 1 as const,
              ref: `e2b://${input.sandboxId}${input.workDir}#${input.executionId}/${node.capabilityId}`,
            })),
          };
        },
        evaluateGate: async (context) => {
          await assertNotCancelled();
          const evaluation = await runSandboxOperation(() => input.evaluateGate(context));
          await assertNotCancelled();
          return evaluation;
        },
        isInterruptionError: (error) => error instanceof StudioBuildCancelledError,
      };
      return await executeStudioBuildGraph(input.graph, adapter, { onCheckpoint: input.onCheckpoint });
    } finally {
      await this.executions.releaseLease(input.executionId, owner);
    }
  }

  async fail(
    executionId: string,
    buildSessionId: string,
    error: { code: string; message: string },
    afterSnapshot?: WorkspaceSnapshot
  ): Promise<StudioBuildCheckpoint | null> {
    const existing = await this.executions.loadCheckpoint(executionId);
    if (!existing || existing.status === "completed" || existing.status === "failed") return existing;
    const failed = this.failedCheckpoint(existing, error, afterSnapshot);
    await this.executions.saveCheckpoint(buildSessionId, failed);
    return failed;
  }

  private failedCheckpoint(
    existing: StudioBuildCheckpoint,
    error: { code: string; message: string },
    afterSnapshot?: WorkspaceSnapshot
  ): StudioBuildCheckpoint {
    const beforeSnapshot = existing.beforeSnapshot;
    return {
      ...existing,
      status: "failed",
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
      nodeStates: existing.nodeStates.map((node) => (node.status === "pending" || node.status === "running" ? { ...node, status: "blocked" } : node)),
      gates: existing.gates.map((gate) => (gate.status === "pending" || gate.status === "running" ? { ...gate, status: "blocked" } : gate)),
      ...(afterSnapshot
        ? {
            afterSnapshotId: afterSnapshot.id,
            afterSnapshot,
            fileDiff: beforeSnapshot ? diffWorkspaceSnapshots(beforeSnapshot, afterSnapshot) : [],
          }
        : {}),
      error,
    };
  }

  async cancel(executionId: string, buildSessionId: string, afterSnapshot?: WorkspaceSnapshot): Promise<StudioBuildCancellationDisposition> {
    const status = await this.executions.getExecutionStatus(executionId);
    if (status === "CANCELLED") return { disposition: "cancelled", checkpoint: await this.executions.loadCheckpoint(executionId) };
    if (status === "FINALIZING" || status === "DELIVERED") return { disposition: "finalization-owned" };
    const existing = await this.executions.loadCheckpoint(executionId);
    if (!existing) return { disposition: "missing" };
    const cancelled = this.failedCheckpoint(
      existing,
      { code: "implementation-cancelled", message: "The Studio build was cancelled before completion." },
      afterSnapshot
    );
    return (await this.executions.saveCancellation(buildSessionId, cancelled))
      ? { disposition: "cancelled", checkpoint: cancelled }
      : { disposition: "finalization-owned" };
  }
}
