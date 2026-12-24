import { type ArtifactGate, type StudioBuildGraph, type StudioBuildGraphNode } from "../../builder/build-graph";

export const STUDIO_ARTIFACT_GATES = ["code", "database", "browser", "deploy"] as const satisfies readonly ArtifactGate[];

export type StudioBuildExecutionStatus = "awaiting_runtime" | "running" | "completed" | "failed";

export type StudioBuildNodeStatus = "pending" | "running" | "completed" | "failed" | "blocked";

export type StudioGateStatus = "pending" | "running" | "passed" | "failed" | "not_applicable" | "blocked";

export interface StudioBuildArtifact {
  contractId: string;
  version: number;
  producerNodeId: string;
  ref: string;
  digest?: string;
}

export interface StudioCapabilityArtifactOutput {
  contractId: string;
  version: number;
  ref: string;
  digest?: string;
}

export interface StudioCapabilityExecutionResult {
  artifacts: readonly StudioCapabilityArtifactOutput[];
}

export interface StudioGateEvaluation {
  status: "passed" | "failed" | "not_applicable";
  evidence: readonly string[];
}

export interface WorkspaceSnapshotFile {
  path: string;
  digest: string;
  size: number;
  /** Optional bounded text used only to derive deterministic line counts. */
  text?: string;
}

export interface WorkspaceSnapshot {
  id: string;
  capturedAt: string;
  files: readonly WorkspaceSnapshotFile[];
}

export interface StudioFileDiff {
  path: string;
  action: "Added" | "Edited" | "Deleted";
  additions: number;
  deletions: number;
  /** False for binary/oversized files where only path, action, and digest are authoritative. */
  countsAvailable: boolean;
}

export interface StudioBuildNodeState {
  nodeId: string;
  status: StudioBuildNodeStatus;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

export interface StudioBuildGateState {
  gate: ArtifactGate;
  required: boolean;
  status: StudioGateStatus;
  evidence: readonly string[];
  checkedAt?: string;
}

export interface StudioBuildExecutionError {
  code: string;
  message: string;
  nodeId?: string;
  gate?: ArtifactGate;
}

export interface StudioBuildCheckpoint {
  executionId: string;
  graphVersion: StudioBuildGraph["version"];
  status: StudioBuildExecutionStatus;
  revision: number;
  updatedAt: string;
  nodeStates: readonly StudioBuildNodeState[];
  artifacts: readonly StudioBuildArtifact[];
  gates: readonly StudioBuildGateState[];
  beforeSnapshotId?: string;
  afterSnapshotId?: string;
  /** Bounded manifests are persisted so a safe checkpoint can resume after worker loss. */
  beforeSnapshot?: WorkspaceSnapshot;
  afterSnapshot?: WorkspaceSnapshot;
  /** Authoritative task-level diff derived only from before/after snapshots. */
  fileDiff: readonly StudioFileDiff[];
  error?: StudioBuildExecutionError;
}

export interface StudioCheckpointStore {
  load(executionId: string): Promise<StudioBuildCheckpoint | null>;
  save(checkpoint: StudioBuildCheckpoint): Promise<void>;
}

export interface StudioCapabilityExecutionContext {
  executionId: string;
  graph: StudioBuildGraph;
  node: StudioBuildGraphNode;
  artifacts: readonly StudioBuildArtifact[];
}

export interface StudioGateEvaluationContext {
  executionId: string;
  graph: StudioBuildGraph;
  gate: ArtifactGate;
  artifacts: readonly StudioBuildArtifact[];
  beforeSnapshot: WorkspaceSnapshot;
  afterSnapshot: WorkspaceSnapshot;
  fileDiff: readonly StudioFileDiff[];
}

export interface StudioBuildRuntimeAdapter {
  executionId: string;
  checkpointStore: StudioCheckpointStore;
  captureWorkspace(): Promise<WorkspaceSnapshot>;
  executeCapability(context: StudioCapabilityExecutionContext): Promise<StudioCapabilityExecutionResult>;
  evaluateGate(context: StudioGateEvaluationContext): Promise<StudioGateEvaluation>;
  /** Platform-owned cancellation/interruption must escape the graph runtime
   * without being rewritten as a failed build checkpoint. */
  isInterruptionError?: (error: unknown) => boolean;
  now?: () => string;
}

export interface ExecuteStudioBuildGraphOptions {
  seedArtifacts?: readonly StudioBuildArtifact[];
  onCheckpoint?: (checkpoint: StudioBuildCheckpoint) => void | Promise<void>;
}
