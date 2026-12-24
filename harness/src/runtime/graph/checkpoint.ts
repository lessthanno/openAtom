import { CAPABILITY_MANIFESTS, getArtifactContract, type ArtifactGate, type StudioBuildGraph } from "../../builder/build-graph";
import {
  type StudioCheckpointStore,
  type StudioBuildCheckpoint,
  type StudioBuildArtifact,
  type StudioBuildGateState,
  STUDIO_ARTIFACT_GATES,
  type StudioBuildNodeStatus,
  type StudioGateStatus,
  type StudioBuildExecutionError,
  type StudioBuildRuntimeAdapter,
  type WorkspaceSnapshot,
  type ExecuteStudioBuildGraphOptions,
} from "./graph-types";
import { validateWorkspaceSnapshot } from "./validate-artifacts";
import { diffWorkspaceSnapshots } from "./workspace-diff";

/** Single-invocation implementation for tests and one-shot runners only. */

export class SingleTurnStudioCheckpointStore implements StudioCheckpointStore {
  private checkpoint: StudioBuildCheckpoint | null = null;

  async load(executionId: string): Promise<StudioBuildCheckpoint | null> {
    return this.checkpoint?.executionId === executionId ? structuredClone(this.checkpoint) : null;
  }

  async save(checkpoint: StudioBuildCheckpoint): Promise<void> {
    this.checkpoint = structuredClone(checkpoint);
  }
}

export function createAwaitingRuntimeCheckpoint(
  graph: StudioBuildGraph,
  executionId: string,
  seedArtifacts: readonly StudioBuildArtifact[] = [],
  now = new Date().toISOString()
): StudioBuildCheckpoint {
  const runtimeNodeIds = new Set(graph.nodes.filter((node) => CAPABILITY_MANIFESTS[node.capabilityId].executor === "studio-runtime").map((node) => node.id));
  return {
    executionId,
    graphVersion: graph.version,
    status: runtimeNodeIds.size > 0 ? "awaiting_runtime" : "completed",
    revision: 1,
    updatedAt: now,
    nodeStates: graph.nodes.map((node) => ({
      nodeId: node.id,
      status: runtimeNodeIds.has(node.id) ? "pending" : "completed",
      ...(!runtimeNodeIds.has(node.id) ? { finishedAt: now } : {}),
    })),
    artifacts: [...seedArtifacts],
    gates: initialGateStates(graph),
    fileDiff: [],
  };
}

function initialGateStates(graph: StudioBuildGraph): StudioBuildGateState[] {
  const required = new Set<ArtifactGate>();
  for (const node of graph.nodes) {
    for (const contractId of node.outputArtifacts) {
      for (const gate of getArtifactContract(contractId)?.completionGates ?? []) required.add(gate);
    }
  }
  return STUDIO_ARTIFACT_GATES.map((gate) => ({
    gate,
    required: required.has(gate),
    status: required.has(gate) ? "pending" : "not_applicable",
    evidence: required.has(gate) ? [] : ["Not required by the selected artifact contracts."],
  }));
}

export function updateNode(
  checkpoint: StudioBuildCheckpoint,
  nodeId: string,
  status: StudioBuildNodeStatus,
  at: string,
  error?: string
): StudioBuildCheckpoint {
  return {
    ...checkpoint,
    nodeStates: checkpoint.nodeStates.map((node) =>
      node.nodeId === nodeId
        ? {
            ...node,
            status,
            ...(status === "running" ? { startedAt: at } : {}),
            ...(status === "completed" || status === "failed" ? { finishedAt: at } : {}),
            ...(error ? { error } : {}),
          }
        : node
    ),
  };
}

export function updateGate(
  checkpoint: StudioBuildCheckpoint,
  gate: ArtifactGate,
  status: StudioGateStatus,
  evidence: readonly string[],
  at: string
): StudioBuildCheckpoint {
  return {
    ...checkpoint,
    gates: checkpoint.gates.map((item) =>
      item.gate === gate
        ? {
            ...item,
            status,
            evidence: [...evidence],
            ...(status !== "running" ? { checkedAt: at } : {}),
          }
        : item
    ),
  };
}

export function blockPendingNodes(checkpoint: StudioBuildCheckpoint): StudioBuildCheckpoint {
  return {
    ...checkpoint,
    nodeStates: checkpoint.nodeStates.map((node) => (node.status === "pending" ? { ...node, status: "blocked" } : node)),
  };
}

export function blockPendingGates(checkpoint: StudioBuildCheckpoint): StudioBuildCheckpoint {
  return {
    ...checkpoint,
    gates: checkpoint.gates.map((gate) => (gate.status === "pending" ? { ...gate, status: "blocked" } : gate)),
  };
}

export function failCheckpoint(checkpoint: StudioBuildCheckpoint, error: StudioBuildExecutionError): StudioBuildCheckpoint {
  return {
    ...checkpoint,
    status: "failed",
    revision: checkpoint.revision + 1,
    error,
  };
}

export function completeCheckpoint(checkpoint: StudioBuildCheckpoint): StudioBuildCheckpoint {
  const { error: _error, ...withoutError } = checkpoint;
  return {
    ...withoutError,
    status: "completed",
    revision: checkpoint.revision + 1,
  };
}

export async function finishFailedExecution(
  adapter: StudioBuildRuntimeAdapter,
  checkpoint: StudioBuildCheckpoint,
  beforeSnapshot: WorkspaceSnapshot,
  error: StudioBuildExecutionError,
  onCheckpoint?: ExecuteStudioBuildGraphOptions["onCheckpoint"]
): Promise<StudioBuildCheckpoint> {
  try {
    const afterSnapshot = validateWorkspaceSnapshot(await adapter.captureWorkspace());
    checkpoint = {
      ...checkpoint,
      afterSnapshotId: afterSnapshot.id,
      afterSnapshot,
      fileDiff: diffWorkspaceSnapshots(beforeSnapshot, afterSnapshot),
    };
  } catch {
    // Preserve the original capability failure. Missing after-snapshot evidence
    // is visible because afterSnapshotId remains absent.
  }
  return persistCheckpoint(adapter, failCheckpoint(checkpoint, error), onCheckpoint);
}

export async function persistCheckpoint(
  adapter: StudioBuildRuntimeAdapter,
  checkpoint: StudioBuildCheckpoint,
  onCheckpoint?: ExecuteStudioBuildGraphOptions["onCheckpoint"]
): Promise<StudioBuildCheckpoint> {
  const next: StudioBuildCheckpoint = {
    ...checkpoint,
    revision: checkpoint.revision + 1,
    updatedAt: getNow(adapter),
  };
  await adapter.checkpointStore.save(next);
  await onCheckpoint?.(next);
  return next;
}

export function getNow(adapter: StudioBuildRuntimeAdapter): string {
  return adapter.now?.() ?? new Date().toISOString();
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
