import { describe, expect, it } from "vitest";

import {
  CAPABILITY_MANIFESTS,
  STUDIO_CAPABILITY_IDS,
  createStudioBuildGraph,
  ensureStudioBuildGraphCapabilities,
  studioBuildNodeId,
  topologicallySortStudioBuildGraph,
  validateStudioBuildGraph,
  type StudioBuildGraph,
} from "@/builder/build-graph";
import { parseBuildPlan } from "@/builder/build-plan";

function planWithRoster(roster: Array<{ personaKey: string; mission: string }>) {
  const plan = parseBuildPlan(
    JSON.stringify({
      intent: "Build a complete dashboard",
      productType: "web",
      roster,
    })
  );
  if (!plan) throw new Error("test fixture must be a valid BuildPlan");
  return plan;
}

describe("StudioBuildGraph contracts", () => {
  it("declares six internal, serial capabilities with versioned artifacts", () => {
    expect(Object.keys(CAPABILITY_MANIFESTS)).toEqual(STUDIO_CAPABILITY_IDS);
    for (const manifest of Object.values(CAPABILITY_MANIFESTS)) {
      expect(manifest.visibility).toBe("internal");
      expect(manifest.execution).toBe("serial");
      expect(manifest.produces).not.toHaveLength(0);
      expect(manifest.produces.every((contract) => contract.version === 1 && contract.producedBy === manifest.id)).toBe(true);
    }
    expect(CAPABILITY_MANIFESTS.planner.executor).toBe("planner-llm");
    expect(CAPABILITY_MANIFESTS.designer.executor).toBe("designer-llm");
    expect(CAPABILITY_MANIFESTS.frontend.executor).toBe("studio-runtime");
    expect(CAPABILITY_MANIFESTS["backend-data"].executor).toBe("studio-runtime");
    expect(CAPABILITY_MANIFESTS.integrator.executor).toBe("studio-runtime");
    expect(CAPABILITY_MANIFESTS.verifier.executor).toBe("studio-runtime");
    expect(CAPABILITY_MANIFESTS.verifier.produces[0]?.completionGates).toEqual(["code", "database", "browser", "deploy"]);
  });

  it("keeps legacy planner and designer rosters valid", () => {
    const plannerOnly = createStudioBuildGraph(planWithRoster([{ personaKey: "planner", mission: "Plan" }]));
    const withDesigner = createStudioBuildGraph(
      planWithRoster([
        { personaKey: "planner", mission: "Plan" },
        { personaKey: "designer", mission: "Design" },
      ])
    );

    expect(plannerOnly.nodes.map((node) => node.capabilityId)).toEqual(["planner"]);
    expect(withDesigner.nodes.map((node) => node.capabilityId)).toEqual(["planner", "designer"]);
    expect(withDesigner.nodes[1]?.dependsOn).toEqual([studioBuildNodeId("planner")]);
  });

  it("generates stable ids and a deterministic topology for implementation branches", () => {
    const graph = createStudioBuildGraph(
      planWithRoster([
        { personaKey: "planner", mission: "Plan" },
        { personaKey: "backend-data", mission: "Build data" },
        { personaKey: "frontend", mission: "Build UI" },
        { personaKey: "designer", mission: "Design" },
        { personaKey: "integrator", mission: "Integrate" },
        { personaKey: "verifier", mission: "Verify" },
      ])
    );

    expect(graph.execution).toBe("serial");
    expect(graph.nodes.map((node) => node.id)).toEqual([
      "studio:planner",
      "studio:backend-data",
      "studio:frontend",
      "studio:designer",
      "studio:integrator",
      "studio:verifier",
    ]);
    const expected = ["planner", "backend-data", "designer", "frontend", "integrator", "verifier"];
    expect(topologicallySortStudioBuildGraph(graph).map((node) => node.capabilityId)).toEqual(expected);
    expect(topologicallySortStudioBuildGraph(graph).map((node) => node.capabilityId)).toEqual(expected);
  });

  it("adds a required backend-data contract without another planner or persona call", () => {
    const graph = createStudioBuildGraph(
      planWithRoster([
        { personaKey: "planner", mission: "Plan" },
        { personaKey: "frontend", mission: "Build UI" },
        { personaKey: "integrator", mission: "Integrate" },
        { personaKey: "verifier", mission: "Verify" },
      ])
    );

    const routed = ensureStudioBuildGraphCapabilities(graph, ["backend-data"]);

    expect(routed.nodes.map((node) => node.capabilityId)).toEqual(["planner", "frontend", "backend-data", "integrator", "verifier"]);
    expect(routed.nodes.find((node) => node.capabilityId === "backend-data")?.dependsOn).toEqual(["studio:planner"]);
    expect(routed.nodes.find((node) => node.capabilityId === "integrator")?.dependsOn).toContain("studio:backend-data");
    expect(CAPABILITY_MANIFESTS["backend-data"].executor).toBe("studio-runtime");
    expect(ensureStudioBuildGraphCapabilities(routed, ["backend-data"])).toBe(routed);
  });

  it("rejects duplicate node ids", () => {
    const graph: StudioBuildGraph = {
      version: 1,
      execution: "serial",
      nodes: [
        { id: "same", capabilityId: "planner", mission: "A", dependsOn: [], inputArtifacts: [], outputArtifacts: [] },
        { id: "same", capabilityId: "designer", mission: "B", dependsOn: [], inputArtifacts: [], outputArtifacts: [] },
      ],
    };

    expect(validateStudioBuildGraph(graph)).toMatchObject({ ok: false, issues: [{ code: "duplicate-node-id" }] });
  });

  it("rejects dependencies on missing nodes", () => {
    const graph: StudioBuildGraph = {
      version: 1,
      execution: "serial",
      nodes: [
        {
          id: "studio:designer",
          capabilityId: "designer",
          mission: "Design",
          dependsOn: ["studio:planner"],
          inputArtifacts: [],
          outputArtifacts: [],
        },
      ],
    };

    expect(validateStudioBuildGraph(graph)).toMatchObject({ ok: false, issues: [{ code: "missing-dependency" }] });
  });

  it("rejects dependency cycles", () => {
    const graph: StudioBuildGraph = {
      version: 1,
      execution: "serial",
      nodes: [
        {
          id: "studio:planner",
          capabilityId: "planner",
          mission: "Plan",
          dependsOn: ["studio:designer"],
          inputArtifacts: [],
          outputArtifacts: [],
        },
        {
          id: "studio:designer",
          capabilityId: "designer",
          mission: "Design",
          dependsOn: ["studio:planner"],
          inputArtifacts: [],
          outputArtifacts: [],
        },
      ],
    };

    expect(validateStudioBuildGraph(graph)).toMatchObject({ ok: false, issues: [{ code: "cycle" }] });
  });
});
