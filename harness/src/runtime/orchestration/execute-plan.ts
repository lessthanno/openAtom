import { formatRepoContext, type GithubRepoContext } from "../../tools/github-fetch";
import { ClaudeCliError } from "../../llm/claude-cli";
import { getPersona, localizePersona } from "../../builder/personas";
import { buildStudioFailureSummary } from "../../studio/failure-summary";
import { type BuildPlan, type RosterStep } from "../../builder/build-plan";
import {
  CAPABILITY_MANIFESTS,
  createStudioBuildGraph,
  topologicallySortStudioBuildGraph,
  type StudioBuildGraph,
  type StudioBuildGraphNode,
} from "../../builder/build-graph";
import type { OrchestratorEvent, OrchestratorRequest } from "../../types";
import { createAwaitingRuntimeCheckpoint, executeStudioBuildGraph, type StudioBuildArtifact, type StudioBuildCheckpoint } from "../studio-build-runtime";
import { type OrchestrationContext } from "./orchestration-context";
import { plannerAttachmentSummary } from "./prepare-plan";
import { runPersona, userFacingCliError } from "./run-persona";

function buildStepInput(args: {
  request: OrchestratorRequest;
  productType: "agent" | "web";
  githubCtx: GithubRepoContext | null;
  priorOutputs: Record<string, string>;
  step: RosterStep;
  graphNode: StudioBuildGraphNode;
}): string {
  const { request, productType, githubCtx, priorOutputs, step, graphNode } = args;
  const parts: string[] = [`User request: ${request.input}`];
  if (step.personaKey === "frontend" || step.personaKey === "backend-data" || step.personaKey === "integrator") {
    parts.push(`Product type (decided by Planner): ${productType}`);
  }
  parts.push(
    `BuildGraph node: ${graphNode.id}`,
    `Input artifacts: ${graphNode.inputArtifacts.join(", ") || "none"}`,
    `Output artifacts: ${graphNode.outputArtifacts.join(", ") || "none"}`
  );
  if (githubCtx) {
    parts.push("", `GitHub repo context:`, formatRepoContext(githubCtx));
  }
  if (request.attachments?.length) {
    parts.push(
      "",
      "Uploaded attachments were already inspected by the Planner. Use the Planner's attachment summary below; do not fetch or request attachment URLs again."
    );
  }
  // Implementation capabilities see the existing SKILL.md so they edit
  // rather than re-authoring from scratch. Planning and design use its summary.
  if (request.existingSkillMd && (step.personaKey === "frontend" || step.personaKey === "backend-data" || step.personaKey === "integrator")) {
    parts.push(
      "",
      "This is an iteration — the agent already exists. Here is the CURRENT SKILL.md. Edit it in place to satisfy the user's new request. Keep the same slug and name unless the user explicitly asked to change them.",
      "",
      "```",
      request.existingSkillMd.slice(0, 6000),
      "```"
    );
  }
  // Thread prior outputs in registry order so downstream personas see them.
  for (const key of Object.keys(priorOutputs)) {
    const persona = getPersona(key);
    if (!persona) continue;
    const text = priorOutputs[key]?.trim();
    if (!text) continue;
    parts.push("", `${persona.role} (${persona.name}) said:`, text);
  }
  parts.push("", `Your mission: ${step.mission}`);
  return parts.join("\n");
}

function buildSeedArtifacts(graph: StudioBuildGraph, outputs: Record<string, string>, executionId: string): StudioBuildArtifact[] {
  const artifacts: StudioBuildArtifact[] = [];
  for (const node of graph.nodes) {
    if (CAPABILITY_MANIFESTS[node.capabilityId].executor === "studio-runtime") continue;
    const output = outputs[node.capabilityId];
    if (output === undefined) continue;
    for (const contractId of node.outputArtifacts) {
      artifacts.push({
        contractId,
        version: 1,
        producerNodeId: node.id,
        ref: `turn://${executionId}/${contractId}`,
        digest: stableTextDigest(output),
      });
    }
  }
  return artifacts;
}

function stableTextDigest(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a32:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export async function* executePlan(
  ctx: OrchestrationContext,
  plan: BuildPlan,
  fromPlanner: boolean,
  githubCtx: GithubRepoContext | null
): AsyncGenerator<OrchestratorEvent, void, unknown> {
  const { request, options, cancellationRequested, cancellationAwareRunner, rawInput, userLanguage, productType, commitRuntimeState, current } = ctx;
  const buildGraph = createStudioBuildGraph(plan);
  const orderedNodes = topologicallySortStudioBuildGraph(buildGraph);
  options.onBuildGraph?.(buildGraph);
  plan = {
    ...plan,
    roster: orderedNodes.map((node) => ({
      personaKey: node.capabilityId,
      mission: node.mission,
      ...(node.skills ? { skills: [...node.skills] } : {}),
    })),
  };
  const consumerPlan: BuildPlan = {
    ...plan,
    // Runtime-owned nodes are hidden routing boundaries, not pending personas.
    roster: orderedNodes
      .filter((node) => CAPABILITY_MANIFESTS[node.capabilityId].executor !== "studio-runtime")
      .map((node) => ({
        personaKey: node.capabilityId,
        mission: node.mission,
        ...(node.skills ? { skills: [...node.skills] } : {}),
      })),
  };
  yield { type: "plan", plan: consumerPlan, fromPlanner };
  // ── Step 4: execute the graph serially ───────────────────────
  // Paid persona calls remain Planner + optional Designer. Runtime-owned graph
  // nodes are routed through onCapabilityRoute without new model calls or UI events.
  // Parallel scheduling is intentionally deferred.
  //
  // Importantly, we do NOT thread the Planner's full raw JSON response
  // downstream — it was only meant for the UI's `plan` event. Feeding the
  // whole blob back into a downstream prompt bloats the request and has been
  // observed to push OpenRouter providers into slow / no-assistant states.
  // A one-line intent summary carries everything downstream needs.
  const plannerSummary = [
    `Intent: ${plan.intent ?? "(unspecified)"}`,
    `Change mode: ${plan.changeMode}`,
    plan.constraints.length ? `Constraints:\n${plan.constraints.map((item) => `- ${item}`).join("\n")}` : "",
    plan.acceptanceCriteria.length ? `Acceptance criteria:\n${plan.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}` : "",
    plan.riskFlags.length ? `Risk flags:\n${plan.riskFlags.map((item) => `- ${item}`).join("\n")}` : "",
    plannerAttachmentSummary(plan) ? `Uploaded attachment summary: ${plannerAttachmentSummary(plan)}` : "",
    plan.rationale ? `Execution rationale: ${plan.rationale}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const outputs: Record<string, string> = { planner: plannerSummary };
  let implementationProgressStarted = false;

  try {
    for (const graphNode of orderedNodes) {
      if (graphNode.capabilityId === "planner") continue;
      if (await cancellationRequested()) return;
      if (graphNode.capabilityId !== "designer" && !implementationProgressStarted) {
        implementationProgressStarted = true;
        yield {
          type: "task_progress",
          stage: "implementation-preparing",
          progressState: "running",
          progressId: "implementation",
          occurredAt: Date.now(),
        };
      }
      if (CAPABILITY_MANIFESTS[graphNode.capabilityId].executor === "studio-runtime") {
        if (!options.buildRuntime) await options.onCapabilityRoute?.(graphNode, buildGraph);
        continue;
      }

      const step: RosterStep = {
        personaKey: graphNode.capabilityId,
        mission: graphNode.mission,
        ...(graphNode.skills ? { skills: [...graphNode.skills] } : {}),
      };

      const profile = getPersona(step.personaKey);
      if (!profile) continue;
      const persona = localizePersona(profile, userLanguage);

      if (step.personaKey === "designer") {
        yield {
          type: "task_progress",
          stage: "design-requested",
          progressState: "running",
          progressId: "design",
          occurredAt: Date.now(),
        };
      }

      const input = buildStepInput({
        request,
        productType,
        githubCtx,
        priorOutputs: outputs,
        step,
        graphNode,
      });

      const result = yield* runPersona(persona, input, rawInput, step.mission, cancellationAwareRunner, current.runtimeState, commitRuntimeState);
      current.runtimeState = result.state;
      if (!result.ok) {
        yield {
          type: "error",
          message: userLanguage === "Chinese" ? `${persona.role}阶段未能生成完整回复。` : `${persona.role} step failed before producing a complete response.`,
        };
        return;
      }
      if (step.personaKey === "designer") {
        yield {
          type: "task_progress",
          stage: "design-response-received",
          progressState: "running",
          progressId: "design",
          occurredAt: Date.now(),
        };
        yield {
          type: "task_progress",
          stage: "design-validated",
          progressState: "completed",
          progressId: "design",
          occurredAt: Date.now(),
        };
      }
      outputs[step.personaKey] = result.full;
    }
  } catch (err) {
    if (err instanceof ClaudeCliError) {
      if (err.reason === "cancelled") return;
      yield { type: "error", message: userFacingCliError(err, userLanguage) };
      return;
    }
    throw err;
  }

  if (!implementationProgressStarted) {
    yield {
      type: "task_progress",
      stage: "implementation-preparing",
      progressState: "running",
      progressId: "implementation",
      occurredAt: Date.now(),
    };
  }

  const executionId = options.buildRuntime?.executionId ?? options.buildExecutionId ?? `studio-build-${Date.now().toString(36)}`;
  const seedArtifacts = buildSeedArtifacts(buildGraph, outputs, executionId);
  const runtimeNodes = orderedNodes.filter((node) => CAPABILITY_MANIFESTS[node.capabilityId].executor === "studio-runtime");
  let buildCheckpoint: StudioBuildCheckpoint;
  if (runtimeNodes.length === 0) {
    buildCheckpoint = createAwaitingRuntimeCheckpoint(buildGraph, executionId, seedArtifacts);
    await options.onBuildCheckpoint?.(buildCheckpoint);
  } else if (options.buildRuntime) {
    buildCheckpoint = await executeStudioBuildGraph(buildGraph, options.buildRuntime, {
      seedArtifacts,
      ...(options.onBuildCheckpoint ? { onCheckpoint: options.onBuildCheckpoint } : {}),
    });
  } else {
    // The current service executes implementation after orchestrate() returns.
    // Until it supplies the adapter, expose an honest hand-off instead of
    // claiming gates, artifacts, or an authoritative file diff completed.
    buildCheckpoint = createAwaitingRuntimeCheckpoint(buildGraph, executionId, seedArtifacts);
    await options.onBuildCheckpoint?.(buildCheckpoint);
  }
  yield { type: "build_graph_state", checkpoint: buildCheckpoint };
  if (buildCheckpoint.status === "failed") {
    yield {
      type: "error",
      message:
        userLanguage === "Chinese"
          ? buildStudioFailureSummary(buildCheckpoint.error?.message, userLanguage)
          : (buildCheckpoint.error?.message ?? "Studio build graph execution failed."),
    };
    return;
  }

  // SKILL.md generation pipeline retired — orchestrator stops here.
  // Code is the artifact; no `final` event with parsed SKILL.md.
}
