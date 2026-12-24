import { CAPABILITY_MANIFESTS, topologicallySortStudioBuildGraph, type StudioBuildGraph } from "../builder/build-graph";
import {
  type StudioBuildRuntimeAdapter,
  type ExecuteStudioBuildGraphOptions,
  type StudioBuildCheckpoint,
  type WorkspaceSnapshot,
  type StudioGateEvaluation,
} from "./graph/graph-types";
import {
  getNow,
  createAwaitingRuntimeCheckpoint,
  persistCheckpoint,
  failCheckpoint,
  blockPendingGates,
  blockPendingNodes,
  errorMessage,
  updateNode,
  finishFailedExecution,
  updateGate,
  completeCheckpoint,
} from "./graph/checkpoint";
import {
  validateResumableCheckpoint,
  isRuntimeArtifact,
  validateSeedArtifacts,
  mergeArtifacts,
  validateWorkspaceSnapshot,
  validateCapabilityArtifacts,
  validateGateEvaluation,
} from "./graph/validate-artifacts";
import { diffWorkspaceSnapshots } from "./graph/workspace-diff";

export async function executeStudioBuildGraph(
  graph: StudioBuildGraph,
  adapter: StudioBuildRuntimeAdapter,
  options: ExecuteStudioBuildGraphOptions = {}
): Promise<StudioBuildCheckpoint> {
  const existing = await adapter.checkpointStore.load(adapter.executionId);
  if (existing?.status === "completed" || existing?.status === "failed") return existing;

  const now = getNow(adapter);
  let checkpoint: StudioBuildCheckpoint;
  try {
    checkpoint = existing
      ? validateResumableCheckpoint(graph, adapter.executionId, existing)
      : {
          ...createAwaitingRuntimeCheckpoint(graph, adapter.executionId, options.seedArtifacts ?? [], now),
          status: "running",
        };
  } catch (error) {
    const invalid = existing ?? createAwaitingRuntimeCheckpoint(graph, adapter.executionId, options.seedArtifacts ?? [], now);
    return persistCheckpoint(
      adapter,
      failCheckpoint(blockPendingGates(blockPendingNodes(invalid)), {
        code: "checkpoint-invalid",
        message: errorMessage(error),
      }),
      options.onCheckpoint
    );
  }

  if (checkpoint.nodeStates.some((node) => node.status === "running")) {
    return persistCheckpoint(
      adapter,
      failCheckpoint(blockPendingGates(blockPendingNodes(checkpoint)), {
        code: "checkpoint-capability-outcome-unknown",
        message: "A capability was in flight when its lease ended. The runtime will not repeat a potentially paid or mutating operation.",
      }),
      options.onCheckpoint
    );
  }

  try {
    const seedArtifacts = options.seedArtifacts ?? checkpoint.artifacts.filter((artifact) => !isRuntimeArtifact(graph, artifact));
    const validatedSeeds = validateSeedArtifacts(graph, seedArtifacts);
    checkpoint = {
      ...checkpoint,
      status: "running",
      artifacts: mergeArtifacts(
        validatedSeeds,
        checkpoint.artifacts.filter((artifact) => isRuntimeArtifact(graph, artifact))
      ),
    };
  } catch (error) {
    return persistCheckpoint(
      adapter,
      failCheckpoint(blockPendingGates(blockPendingNodes(checkpoint)), {
        code: "seed-artifact-invalid",
        message: errorMessage(error),
      }),
      options.onCheckpoint
    );
  }

  let beforeSnapshot: WorkspaceSnapshot;
  try {
    beforeSnapshot = checkpoint.beforeSnapshot
      ? validateWorkspaceSnapshot(checkpoint.beforeSnapshot)
      : validateWorkspaceSnapshot(await adapter.captureWorkspace());
  } catch (error) {
    rethrowIfInterrupted(adapter, error);
    return persistCheckpoint(
      adapter,
      failCheckpoint(blockPendingGates(blockPendingNodes(checkpoint)), {
        code: "before-snapshot-failed",
        message: errorMessage(error),
      }),
      options.onCheckpoint
    );
  }
  if (!checkpoint.beforeSnapshot) {
    checkpoint = {
      ...checkpoint,
      beforeSnapshotId: beforeSnapshot.id,
      beforeSnapshot,
    };
    checkpoint = await persistCheckpoint(adapter, checkpoint, options.onCheckpoint);
  }

  const runtimeNodes = topologicallySortStudioBuildGraph(graph).filter((node) => CAPABILITY_MANIFESTS[node.capabilityId].executor === "studio-runtime");
  for (const node of runtimeNodes) {
    if (checkpoint.nodeStates.find((state) => state.nodeId === node.id)?.status === "completed") continue;
    checkpoint = await persistCheckpoint(adapter, updateNode(checkpoint, node.id, "running", getNow(adapter)), options.onCheckpoint);
    try {
      const result = await adapter.executeCapability({
        executionId: adapter.executionId,
        graph,
        node,
        artifacts: checkpoint.artifacts,
      });
      const artifacts = validateCapabilityArtifacts(node, result);
      checkpoint = {
        ...updateNode(checkpoint, node.id, "completed", getNow(adapter)),
        artifacts: [...checkpoint.artifacts, ...artifacts],
      };
      checkpoint = await persistCheckpoint(adapter, checkpoint, options.onCheckpoint);
    } catch (error) {
      rethrowIfInterrupted(adapter, error);
      checkpoint = updateNode(checkpoint, node.id, "failed", getNow(adapter), errorMessage(error));
      checkpoint = blockPendingNodes(checkpoint);
      checkpoint = blockPendingGates(checkpoint);
      return finishFailedExecution(
        adapter,
        checkpoint,
        beforeSnapshot,
        {
          code: "capability-execution-failed",
          message: errorMessage(error),
          nodeId: node.id,
        },
        options.onCheckpoint
      );
    }
  }

  let afterSnapshot: WorkspaceSnapshot;
  try {
    afterSnapshot = checkpoint.afterSnapshot
      ? validateWorkspaceSnapshot(checkpoint.afterSnapshot)
      : validateWorkspaceSnapshot(await adapter.captureWorkspace());
  } catch (error) {
    rethrowIfInterrupted(adapter, error);
    return persistCheckpoint(
      adapter,
      failCheckpoint(blockPendingGates(checkpoint), {
        code: "after-snapshot-failed",
        message: errorMessage(error),
      }),
      options.onCheckpoint
    );
  }
  const fileDiff = diffWorkspaceSnapshots(beforeSnapshot, afterSnapshot);
  checkpoint = await persistCheckpoint(
    adapter,
    {
      ...checkpoint,
      afterSnapshotId: afterSnapshot.id,
      afterSnapshot,
      fileDiff,
    },
    options.onCheckpoint
  );

  for (const gateState of checkpoint.gates.filter((gate) => gate.required && gate.status !== "passed" && gate.status !== "not_applicable")) {
    checkpoint = await persistCheckpoint(adapter, updateGate(checkpoint, gateState.gate, "running", [], getNow(adapter)), options.onCheckpoint);
    let evaluation: StudioGateEvaluation;
    try {
      evaluation = validateGateEvaluation(
        await adapter.evaluateGate({
          executionId: adapter.executionId,
          graph,
          gate: gateState.gate,
          artifacts: checkpoint.artifacts,
          beforeSnapshot,
          afterSnapshot,
          fileDiff,
        })
      );
    } catch (error) {
      rethrowIfInterrupted(adapter, error);
      checkpoint = updateGate(checkpoint, gateState.gate, "failed", [errorMessage(error)], getNow(adapter));
      checkpoint = blockPendingGates(checkpoint);
      return persistCheckpoint(
        adapter,
        failCheckpoint(checkpoint, {
          code: "gate-evaluation-failed",
          message: errorMessage(error),
          gate: gateState.gate,
        }),
        options.onCheckpoint
      );
    }
    checkpoint = await persistCheckpoint(
      adapter,
      updateGate(checkpoint, gateState.gate, evaluation.status, evaluation.evidence, getNow(adapter)),
      options.onCheckpoint
    );
    if (evaluation.status === "failed") {
      checkpoint = blockPendingGates(checkpoint);
      return persistCheckpoint(
        adapter,
        failCheckpoint(checkpoint, {
          code: "completion-gate-failed",
          message: `${gateState.gate} gate failed`,
          gate: gateState.gate,
        }),
        options.onCheckpoint
      );
    }
  }

  return persistCheckpoint(adapter, completeCheckpoint(checkpoint), options.onCheckpoint);
}

function rethrowIfInterrupted(adapter: StudioBuildRuntimeAdapter, error: unknown): void {
  if (adapter.isInterruptionError?.(error)) throw error;
}

export { STUDIO_ARTIFACT_GATES } from "./graph/graph-types";
export type { StudioBuildExecutionStatus } from "./graph/graph-types";
export type { StudioBuildNodeStatus } from "./graph/graph-types";
export type { StudioGateStatus } from "./graph/graph-types";
export type { StudioBuildArtifact } from "./graph/graph-types";
export type { StudioCapabilityArtifactOutput } from "./graph/graph-types";
export type { StudioCapabilityExecutionResult } from "./graph/graph-types";
export type { StudioGateEvaluation } from "./graph/graph-types";
export type { WorkspaceSnapshotFile } from "./graph/graph-types";
export type { WorkspaceSnapshot } from "./graph/graph-types";
export type { StudioFileDiff } from "./graph/graph-types";
export type { StudioBuildNodeState } from "./graph/graph-types";
export type { StudioBuildGateState } from "./graph/graph-types";
export type { StudioBuildExecutionError } from "./graph/graph-types";
export type { StudioBuildCheckpoint } from "./graph/graph-types";
export type { StudioCheckpointStore } from "./graph/graph-types";
export type { StudioCapabilityExecutionContext } from "./graph/graph-types";
export type { StudioGateEvaluationContext } from "./graph/graph-types";
export type { StudioBuildRuntimeAdapter } from "./graph/graph-types";
export type { ExecuteStudioBuildGraphOptions } from "./graph/graph-types";
export { SingleTurnStudioCheckpointStore } from "./graph/checkpoint";
export { createAwaitingRuntimeCheckpoint } from "./graph/checkpoint";
export { diffWorkspaceSnapshots } from "./graph/workspace-diff";
