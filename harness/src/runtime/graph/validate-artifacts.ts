import { CAPABILITY_MANIFESTS, getArtifactContract, type StudioBuildGraph, type StudioBuildGraphNode } from "../../builder/build-graph";
import {
  type StudioCapabilityExecutionResult,
  type StudioBuildArtifact,
  type StudioGateEvaluation,
  type WorkspaceSnapshot,
  type StudioBuildCheckpoint,
} from "./graph-types";

export function validateCapabilityArtifacts(node: StudioBuildGraphNode, result: StudioCapabilityExecutionResult): StudioBuildArtifact[] {
  const expected = [...node.outputArtifacts].sort();
  const actual = result.artifacts.map((artifact) => artifact.contractId).sort();
  if (new Set(actual).size !== actual.length || expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
    throw new Error(`node ${node.id} must materialize exactly: ${expected.join(", ") || "no artifacts"}`);
  }
  return result.artifacts.map((artifact) => {
    const contract = getArtifactContract(artifact.contractId);
    if (!contract || contract.version !== artifact.version) {
      throw new Error(`artifact ${artifact.contractId} has an unsupported contract version`);
    }
    if (!artifact.ref.trim()) throw new Error(`artifact ${artifact.contractId} is missing a durable or turn-scoped ref`);
    return {
      contractId: artifact.contractId,
      version: artifact.version,
      producerNodeId: node.id,
      ref: artifact.ref,
      ...(artifact.digest ? { digest: artifact.digest } : {}),
    };
  });
}

export function validateSeedArtifacts(graph: StudioBuildGraph, artifacts: readonly StudioBuildArtifact[]): StudioBuildArtifact[] {
  const seedNodes = graph.nodes.filter((node) => CAPABILITY_MANIFESTS[node.capabilityId].executor !== "studio-runtime");
  const expected = seedNodes.flatMap((node) => node.outputArtifacts).sort();
  const actual = artifacts.map((artifact) => artifact.contractId).sort();
  if (new Set(actual).size !== actual.length || expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
    throw new Error(`seed artifacts must materialize exactly: ${expected.join(", ") || "no artifacts"}`);
  }
  const nodeById = new Map(seedNodes.map((node) => [node.id, node]));
  return artifacts.map((artifact) => {
    const contract = getArtifactContract(artifact.contractId);
    const producer = nodeById.get(artifact.producerNodeId);
    if (!contract || contract.version !== artifact.version || !producer?.outputArtifacts.includes(artifact.contractId)) {
      throw new Error(`seed artifact ${artifact.contractId} does not match its producer contract`);
    }
    if (!artifact.ref.trim()) throw new Error(`seed artifact ${artifact.contractId} is missing a ref`);
    return { ...artifact };
  });
}

export function validateGateEvaluation(evaluation: StudioGateEvaluation): StudioGateEvaluation {
  if (!evaluation.evidence.length || evaluation.evidence.some((item) => !item.trim())) {
    throw new Error("gate evaluation requires direct, non-empty evidence");
  }
  return {
    status: evaluation.status,
    evidence: [...evaluation.evidence],
  };
}

export function validateWorkspaceSnapshot(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  if (!snapshot.id.trim()) throw new Error("workspace snapshot id is required");
  const paths = snapshot.files.map((file) => file.path);
  if (paths.some((path) => !path || path.startsWith("/") || path.includes("\\") || path.split("/").includes(".."))) {
    throw new Error("workspace snapshot paths must be relative and traversal-free");
  }
  if (new Set(paths).size !== paths.length) throw new Error("workspace snapshot paths must be unique");
  if (snapshot.files.some((file) => !file.digest.trim() || !Number.isSafeInteger(file.size) || file.size < 0)) {
    throw new Error("workspace snapshot files require a digest and non-negative integer size");
  }
  return snapshot;
}

export function validateResumableCheckpoint(graph: StudioBuildGraph, executionId: string, checkpoint: StudioBuildCheckpoint): StudioBuildCheckpoint {
  if (checkpoint.executionId !== executionId || checkpoint.graphVersion !== graph.version) {
    throw new Error("checkpoint does not match the requested build graph version");
  }
  const expectedNodeIds = graph.nodes.map((node) => node.id).sort();
  const actualNodeIds = checkpoint.nodeStates.map((node) => node.nodeId).sort();
  if (expectedNodeIds.length !== actualNodeIds.length || expectedNodeIds.some((nodeId, index) => nodeId !== actualNodeIds[index])) {
    throw new Error("checkpoint node set does not match the requested build graph");
  }
  if (!Number.isSafeInteger(checkpoint.revision) || checkpoint.revision < 1) {
    throw new Error("checkpoint revision must be a positive safe integer");
  }
  return checkpoint;
}

export function isRuntimeArtifact(graph: StudioBuildGraph, artifact: StudioBuildArtifact): boolean {
  const producer = graph.nodes.find((node) => node.id === artifact.producerNodeId);
  return producer ? CAPABILITY_MANIFESTS[producer.capabilityId].executor === "studio-runtime" : false;
}

export function mergeArtifacts(left: readonly StudioBuildArtifact[], right: readonly StudioBuildArtifact[]): StudioBuildArtifact[] {
  const merged = new Map<string, StudioBuildArtifact>();
  for (const artifact of [...left, ...right]) merged.set(artifact.contractId, artifact);
  return [...merged.values()];
}
