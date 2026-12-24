/**
 * Pure Studio build-graph contracts.
 *
 * The graph is an internal execution model. Capability ids describe bounded
 * work, not user-visible teammates, and the first runtime remains deliberately
 * serial even when the DAG exposes independent branches.
 */

import type { BuildPlan } from "./build-plan";

export const STUDIO_CAPABILITY_IDS = ["planner", "designer", "frontend", "backend-data", "integrator", "verifier"] as const;

export type StudioCapabilityId = (typeof STUDIO_CAPABILITY_IDS)[number];
export type ArtifactGate = "code" | "database" | "browser" | "deploy";
export type CapabilityExecutor = "planner-llm" | "designer-llm" | "studio-runtime";

export interface ArtifactContract {
  /** Stable, versioned artifact name used at capability boundaries. */
  id: string;
  version: 1;
  producedBy: StudioCapabilityId;
  /** Capabilities that may consume this artifact when present in a graph. */
  consumedBy: readonly StudioCapabilityId[];
  /** Gates that must eventually attest this artifact before release. */
  completionGates: readonly ArtifactGate[];
}

export interface CapabilityManifest {
  id: StudioCapabilityId;
  visibility: "internal";
  execution: "serial";
  /** Existing paid LLM calls stay limited to Planner and optional Designer. */
  executor: CapabilityExecutor;
  summary: string;
  consumes: readonly string[];
  produces: readonly ArtifactContract[];
}

export interface StudioBuildGraphNode {
  /** Stable for the same capability across equivalent plans. */
  id: string;
  capabilityId: StudioCapabilityId;
  mission: string;
  skills?: readonly string[];
  dependsOn: readonly string[];
  inputArtifacts: readonly string[];
  outputArtifacts: readonly string[];
}

export interface StudioBuildGraph {
  version: 1;
  execution: "serial";
  nodes: readonly StudioBuildGraphNode[];
}

export type BuildGraphValidationCode = "duplicate-node-id" | "missing-dependency" | "cycle";

export interface BuildGraphValidationIssue {
  code: BuildGraphValidationCode;
  nodeId: string;
  message: string;
}

export type BuildGraphValidationResult = { ok: true; orderedNodeIds: readonly string[] } | { ok: false; issues: readonly BuildGraphValidationIssue[] };

const artifacts = {
  plan: {
    id: "studio-build-plan-v3",
    version: 1,
    producedBy: "planner",
    consumedBy: ["designer", "frontend", "backend-data", "integrator", "verifier"],
    completionGates: [],
  },
  design: {
    id: "studio-design-brief-v2",
    version: 1,
    producedBy: "designer",
    consumedBy: ["frontend", "integrator", "verifier"],
    completionGates: [],
  },
  frontend: {
    id: "studio.frontend-artifact.v1",
    version: 1,
    producedBy: "frontend",
    consumedBy: ["integrator", "verifier"],
    completionGates: ["code", "browser"],
  },
  backendData: {
    id: "studio.backend-data-artifact.v1",
    version: 1,
    producedBy: "backend-data",
    consumedBy: ["integrator", "verifier"],
    completionGates: ["code", "database"],
  },
  integrated: {
    id: "studio.integrated-build.v1",
    version: 1,
    producedBy: "integrator",
    consumedBy: ["verifier"],
    completionGates: ["code", "database", "browser"],
  },
  verification: {
    id: "studio.verification-report.v1",
    version: 1,
    producedBy: "verifier",
    consumedBy: [],
    completionGates: ["code", "database", "browser", "deploy"],
  },
} as const satisfies Record<string, ArtifactContract>;

export const CAPABILITY_MANIFESTS: Readonly<Record<StudioCapabilityId, CapabilityManifest>> = {
  planner: {
    id: "planner",
    visibility: "internal",
    execution: "serial",
    executor: "planner-llm",
    summary: "Turns the request into an executable build contract.",
    consumes: [],
    produces: [artifacts.plan],
  },
  designer: {
    id: "designer",
    visibility: "internal",
    execution: "serial",
    executor: "designer-llm",
    summary: "Defines an implementation-ready interface direction.",
    consumes: [artifacts.plan.id],
    produces: [artifacts.design],
  },
  frontend: {
    id: "frontend",
    visibility: "internal",
    execution: "serial",
    executor: "studio-runtime",
    summary: "Implements the user-facing application surface.",
    consumes: [artifacts.plan.id, artifacts.design.id],
    produces: [artifacts.frontend],
  },
  "backend-data": {
    id: "backend-data",
    visibility: "internal",
    execution: "serial",
    executor: "studio-runtime",
    summary: "Implements server and data behavior within the requested boundary.",
    consumes: [artifacts.plan.id],
    produces: [artifacts.backendData],
  },
  integrator: {
    id: "integrator",
    visibility: "internal",
    execution: "serial",
    executor: "studio-runtime",
    summary: "Connects selected implementation artifacts into one build.",
    consumes: [artifacts.plan.id, artifacts.design.id, artifacts.frontend.id, artifacts.backendData.id],
    produces: [artifacts.integrated],
  },
  verifier: {
    id: "verifier",
    visibility: "internal",
    execution: "serial",
    executor: "studio-runtime",
    summary: "Evaluates the build against its acceptance and release gates.",
    consumes: [artifacts.plan.id, artifacts.design.id, artifacts.frontend.id, artifacts.backendData.id, artifacts.integrated.id],
    produces: [artifacts.verification],
  },
};

const capabilityPredecessors: Readonly<Record<StudioCapabilityId, readonly StudioCapabilityId[]>> = {
  planner: [],
  designer: ["planner"],
  frontend: ["planner", "designer"],
  "backend-data": ["planner"],
  integrator: ["planner", "designer", "frontend", "backend-data"],
  verifier: ["planner", "designer", "frontend", "backend-data", "integrator"],
};

const defaultCapabilityMission: Readonly<Record<StudioCapabilityId, string>> = {
  planner: "Define the build contract",
  designer: "Define the interface direction",
  frontend: "Implement the user-facing surface",
  "backend-data": "Implement server and persistent data behavior",
  integrator: "Connect implementation artifacts",
  verifier: "Verify acceptance and completion gates",
};

export function studioBuildNodeId(capabilityId: StudioCapabilityId): string {
  return `studio:${capabilityId}`;
}

export function getArtifactContract(contractId: string): ArtifactContract | undefined {
  for (const manifest of Object.values(CAPABILITY_MANIFESTS)) {
    const contract = manifest.produces.find((candidate) => candidate.id === contractId);
    if (contract) return contract;
  }
  return undefined;
}

/** Build a deterministic DAG from the compatibility BuildPlan.roster field. */
export function createStudioBuildGraph(plan: BuildPlan): StudioBuildGraph {
  const selected = new Set<StudioCapabilityId>(plan.roster.map((step) => step.personaKey));
  const producedArtifacts = new Map<StudioCapabilityId, readonly string[]>(
    STUDIO_CAPABILITY_IDS.map((id) => [id, CAPABILITY_MANIFESTS[id].produces.map((contract) => contract.id)])
  );

  const graph: StudioBuildGraph = {
    version: 1,
    execution: "serial",
    nodes: plan.roster.map((step) => {
      const predecessors = capabilityPredecessors[step.personaKey].filter((id) => selected.has(id));
      return {
        id: studioBuildNodeId(step.personaKey),
        capabilityId: step.personaKey,
        mission: step.mission,
        ...(step.skills ? { skills: step.skills } : {}),
        dependsOn: predecessors.map(studioBuildNodeId),
        inputArtifacts: predecessors.flatMap((id) => producedArtifacts.get(id) ?? []),
        outputArtifacts: producedArtifacts.get(step.personaKey) ?? [],
      };
    }),
  };

  const validation = validateStudioBuildGraph(graph);
  if (!validation.ok) {
    throw new Error(`Invalid StudioBuildGraph: ${validation.issues.map((issue) => issue.message).join("; ")}`);
  }
  return graph;
}

/**
 * Deterministically add required contract capabilities without invoking a
 * planner again. This is used for requirements that can be proven from
 * durable product state, such as an existing persistence manifest.
 */
export function ensureStudioBuildGraphCapabilities(graph: StudioBuildGraph, requiredCapabilities: readonly StudioCapabilityId[]): StudioBuildGraph {
  const validation = validateStudioBuildGraph(graph);
  if (!validation.ok) {
    throw new Error(`Invalid StudioBuildGraph: ${validation.issues.map((issue) => issue.message).join("; ")}`);
  }
  const selected = new Set(graph.nodes.map((node) => node.capabilityId));
  const beforeSize = selected.size;
  for (const capabilityId of requiredCapabilities) selected.add(capabilityId);
  if (selected.size === beforeSize) return graph;

  const existing = new Map(graph.nodes.map((node) => [node.capabilityId, node]));
  return createStudioBuildGraph({
    intent: "Preserve the existing build contract and enforce required capabilities",
    productType: "web",
    changeMode: "iterate",
    roster: STUDIO_CAPABILITY_IDS.filter((capabilityId) => selected.has(capabilityId)).map((capabilityId) => {
      const node = existing.get(capabilityId);
      return {
        personaKey: capabilityId,
        mission: node?.mission ?? defaultCapabilityMission[capabilityId],
        ...(node?.skills ? { skills: [...node.skills] } : {}),
      };
    }),
    constraints: [],
    acceptanceCriteria: [],
    riskFlags: [],
  });
}

/** Validate ids and dependencies, then compute a stable topological order. */
export function validateStudioBuildGraph(graph: StudioBuildGraph): BuildGraphValidationResult {
  const issues: BuildGraphValidationIssue[] = [];
  const nodesById = new Map<string, StudioBuildGraphNode>();
  for (const node of graph.nodes) {
    if (nodesById.has(node.id)) {
      issues.push({ code: "duplicate-node-id", nodeId: node.id, message: `node id ${node.id} is not unique` });
    } else {
      nodesById.set(node.id, node);
    }
  }
  for (const node of graph.nodes) {
    for (const dependencyId of node.dependsOn) {
      if (!nodesById.has(dependencyId)) {
        issues.push({
          code: "missing-dependency",
          nodeId: node.id,
          message: `node ${node.id} depends on missing node ${dependencyId}`,
        });
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  const orderedNodeIds = stableTopologicalNodeIds(graph.nodes);
  if (!orderedNodeIds) {
    return {
      ok: false,
      issues: [{ code: "cycle", nodeId: graph.nodes[0]?.id ?? "graph", message: "graph contains a dependency cycle" }],
    };
  }
  return { ok: true, orderedNodeIds };
}

/** Return nodes in deterministic dependency order without mutating the graph. */
export function topologicallySortStudioBuildGraph(graph: StudioBuildGraph): readonly StudioBuildGraphNode[] {
  const validation = validateStudioBuildGraph(graph);
  if (!validation.ok) {
    throw new Error(`Invalid StudioBuildGraph: ${validation.issues.map((issue) => issue.message).join("; ")}`);
  }
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  return validation.orderedNodeIds.map((id) => nodesById.get(id) as StudioBuildGraphNode);
}

function stableTopologicalNodeIds(nodes: readonly StudioBuildGraphNode[]): string[] | null {
  const orderIndex = new Map(nodes.map((node, index) => [node.id, index]));
  const indegree = new Map(nodes.map((node) => [node.id, node.dependsOn.length]));
  const dependents = new Map(nodes.map((node) => [node.id, [] as string[]]));
  for (const node of nodes) {
    for (const dependencyId of node.dependsOn) dependents.get(dependencyId)?.push(node.id);
  }

  const ready = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  const result: string[] = [];
  while (ready.length > 0) {
    ready.sort((left, right) => (orderIndex.get(left) ?? 0) - (orderIndex.get(right) ?? 0));
    const next = ready.shift() as string;
    result.push(next);
    for (const dependentId of dependents.get(next) ?? []) {
      const nextDegree = (indegree.get(dependentId) ?? 0) - 1;
      indegree.set(dependentId, nextDegree);
      if (nextDegree === 0) ready.push(dependentId);
    }
  }
  return result.length === nodes.length ? result : null;
}
