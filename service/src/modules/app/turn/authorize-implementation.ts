import { studioStopSummary } from "./public-events";
import { requestHash, type ScopedCheckpoint } from "./recovery-scope";
import { selectStack, stackNotice, webStacks } from "./stack-selection";
import { mountedStack, environmentFiles } from "./web-environment";
import { isLegacyNextWorkspace } from "../legacy-next";
import { createAwaitingRuntimeCheckpoint, createStudioBuildGraph, ensureStudioBuildGraphCapabilities } from "@atoms-demo/harness";
import { publicStudioBuildCheckpoint } from "../studio-build-checkpoint-projection";
import { deliveryManifestRequiresPersistence, studioStorageRequirements } from "../studio-persistence-routing";
import { type PlanBuildResult } from "./plan-build";

export async function authorizeImplementation(ctx: PlanBuildResult) {
  const {
    services,
    result,
    recordTurnIncrement,
    send,
    rememberTurnFileDiff,
    terminalOutcome,
    session,
    messageForClaude,
    buildGraphSession,
    beforeWorkspaceSnapshot,
    existingDeliveryManifestText,
    durableStudioBuildSessionId,
    studioExecutionId,
    directPatchMode,
    persistStudioFailureCheckpoint,
    engineerSkillMd,
    studioBuildGraphRef,
  } = ctx;
  let { awaitingStudioCheckpoint } = ctx;
  const recovered = ctx.recoveredScope;
  const taskActions = ctx.approvedPlan?.taskActions ?? recovered?.taskActions;
  const storage = ctx.approvedPlan?.taskStorage ?? studioStorageRequirements({
    deliveryManifestText: existingDeliveryManifestText,
    firstBuild: !directPatchMode,
    userRequest: [ctx.params.message, ctx.approvedPlan?.clarifications].filter(Boolean).join("\n"),
    approvedPlan: ctx.approvedPlan?.summary,
    buildSpec: directPatchMode ? "" : [ctx.approvedPlan?.brief, engineerSkillMd].filter(Boolean).join("\n"),
  });
  const persistenceRequired = recovered?.database ?? storage.database;
  const restoreAfterReload = storage.restoreAfterReload || Boolean(recovered?.restoreAfterReload);
  const restoreBoard = Boolean(storage.restoreBoard || recovered?.restoreBoard);
  let studioBuildGraph = studioBuildGraphRef.current;
  let graphRequiresNewCheckpoint = false;
  const hasRuntimeCapability = studioBuildGraph?.nodes.some((node) => node.capabilityId !== "planner" && node.capabilityId !== "designer") ?? false;
  if (!hasRuntimeCapability) {
    const includeDesigner = studioBuildGraph?.nodes.some((node) => node.capabilityId === "designer") ?? !directPatchMode;
    studioBuildGraph = createStudioBuildGraph({
      intent: messageForClaude.slice(0, 200) || "Continue the existing Studio build",
      productType: "web",
      changeMode: directPatchMode ? "iterate" : "create",
      roster: [
        { personaKey: "planner", mission: directPatchMode ? "Reuse the persisted build contract" : "Define the build contract" },
        ...(includeDesigner ? ([{ personaKey: "designer", mission: "Define the interface direction" }] as const) : []),
        { personaKey: "frontend", mission: "Implement the user-facing surface" },
        { personaKey: "integrator", mission: "Connect implementation artifacts" },
        { personaKey: "verifier", mission: "Verify acceptance and completion gates" },
      ],
      constraints: [],
      acceptanceCriteria: ["The generated app passes code and browser completion gates"],
      riskFlags: [],
    });
    graphRequiresNewCheckpoint = true;
  }
  if (studioBuildGraph && (persistenceRequired || deliveryManifestRequiresPersistence(existingDeliveryManifestText))) {
    const routedGraph = ensureStudioBuildGraphCapabilities(studioBuildGraph, ["backend-data"]);
    graphRequiresNewCheckpoint ||= routedGraph !== studioBuildGraph;
    studioBuildGraph = routedGraph;
  }
  if (studioBuildGraph && graphRequiresNewCheckpoint) {
    const persistedSeedArtifacts = (awaitingStudioCheckpoint?.artifacts ?? []).filter(
      (artifact) => artifact.producerNodeId === "studio:planner" || artifact.producerNodeId === "studio:designer"
    );
    const persistedSeedIds = new Set(persistedSeedArtifacts.map((artifact) => artifact.producerNodeId));
    const missingSeedArtifacts = studioBuildGraph.nodes
      .filter((node) => node.capabilityId === "planner" || node.capabilityId === "designer")
      .filter((node) => !persistedSeedIds.has(node.id))
      .flatMap((node) =>
        node.outputArtifacts.map((contractId) => ({
          contractId,
          version: 1 as const,
          producerNodeId: node.id,
          ref: `turn://${studioExecutionId}/${node.capabilityId}`,
        }))
      );
    awaitingStudioCheckpoint = createAwaitingRuntimeCheckpoint(studioBuildGraph, studioExecutionId, [...persistedSeedArtifacts, ...missingSeedArtifacts]);
  }

  if (!durableStudioBuildSessionId || !beforeWorkspaceSnapshot || !studioBuildGraph || !awaitingStudioCheckpoint) {
    result.error = !durableStudioBuildSessionId
      ? "Studio BuildGraph requires a durable BuildSession before implementation."
      : !beforeWorkspaceSnapshot
        ? "Studio BuildGraph could not capture the required before-workspace snapshot."
        : "Studio BuildGraph did not produce an executable checkpoint.";
    await recordTurnIncrement(session);
    return;
  }
  const files = beforeWorkspaceSnapshot.files;
  const existing = directPatchMode ? mountedStack(files) : undefined;
  const selected = ctx.approvedPlan?.stackSelection ?? (recovered?.stack
    ? { ok: true as const, explicit: true, stack: recovered.stack }
    : selectStack(ctx.params.message,existing));
  const stop = (reason:string):undefined => {
    result.unsupportedStack = result.error = stackNotice(reason, ctx.responseLanguage);
    ctx.emit.agentSpeak("lead", result.error);
    return undefined;
  };
  if (!selected.ok) return stop(selected.reason);
  const target = isLegacyNextWorkspace(files) ? undefined : selected.stack;
  if (selected.explicit && (!target || directPatchMode && target !== existing)) return stop(webStacks[selected.stack].title);
  const initialize = !directPatchMode && !existingDeliveryManifestText && target && target!=="react" && mountedStack(files)!==target;
  const frontend = initialize ? environmentFiles(target,files) : [];
  if (initialize && !frontend.length) return stop(webStacks[target].title);
  const enforceStack = !!target && (selected.explicit || target !== "react");
  try {
    const scoped: ScopedCheckpoint = ctx.approvedPlan || recovered ? {
      ...awaitingStudioCheckpoint,
      studioScope: {
        requestHash: recovered?.requestHash ?? requestHash(ctx.params.message),
        ...(target ? { stack: target } : {}), ...(taskActions ? { taskActions } : {}),
        database: persistenceRequired, restoreAfterReload, restoreBoard,
      },
    } : awaitingStudioCheckpoint;
    awaitingStudioCheckpoint = await services.studioBuildRuntime.prepare(durableStudioBuildSessionId, scoped, beforeWorkspaceSnapshot);
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    await recordTurnIncrement(session);
    return;
  }
  const implementationDisposition = await services.studioBuildRuntime.beginImplementation(studioExecutionId);
  if (implementationDisposition === "terminal") {
    const durableTerminalOutcome = await services.studioBuildRuntime.getTerminalOutcome(studioExecutionId);
    result.requiresSnapshot = true;
    if (durableTerminalOutcome) {
      terminalOutcome.status = durableTerminalOutcome;
      if (durableTerminalOutcome === "failed") {
        result.error = awaitingStudioCheckpoint.error?.message || "The durable Studio execution failed before completion.";
      } else if (durableTerminalOutcome === "cancelled") {
        result.summary = studioStopSummary(ctx.responseLanguage);
      } else {
        result.delivered = true;
        const changedFiles = awaitingStudioCheckpoint.fileDiff.length;
        result.summary = ctx.responseLanguage === "Chinese"
          ? `本轮已完成。已恢复完整执行记录和${changedFiles > 0 ? `${changedFiles} 个文件的修改` : "验证结果"}。请在预览中查看。`
          : `This run is complete. The full activity history and ${changedFiles > 0 ? `code changes across ${changedFiles} file${changedFiles === 1 ? "" : "s"}` : "verification result"} were restored. Review the result in Preview.`;
      }
    }
    await rememberTurnFileDiff(
      awaitingStudioCheckpoint.fileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
      { final: true }
    );
    send({ type: "build_graph_state", checkpoint: publicStudioBuildCheckpoint(awaitingStudioCheckpoint) });
    await recordTurnIncrement(buildGraphSession);
    return;
  }
  if (implementationDisposition === "unsafe-in-flight") {
    result.error = "The prior implementation lease ended with an unknown outcome; refusing to repeat a potentially paid model call.";
    const unsafeCheckpoint = await services.studioBuildRuntime.fail(studioExecutionId, durableStudioBuildSessionId, {
      code: "implementation-outcome-unknown",
      message: result.error,
    });
    if (unsafeCheckpoint) {
      await rememberTurnFileDiff(
        unsafeCheckpoint.fileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
        { final: true }
      );
    }
    await recordTurnIncrement(buildGraphSession);
    return;
  }
  const shouldRunStudioImplementation = implementationDisposition === "run";
  const failStudioBuild = persistStudioFailureCheckpoint;

  // BuildGraph runtime capabilities are post-implementation contract
  // boundaries, not extra paid personas. A fresh web build still enters
  // the existing single Agent SDK implementation loop. Use a generated
  // spec when present, but
  // otherwise give Impl the original build request directly.
  const implementationContext = engineerSkillMd.trim() || messageForClaude.trim();

  return {
    ...ctx,
    taskActions, target, frontend, enforceStack, legacyVue: directPatchMode && existing === "vue" && files.some(f => f.path==="frontend/src/main.tsx") && !files.some(f=>f.path==="frontend/src/main.ts"),
    persistenceRequired,
    restoreAfterReload,
    restoreBoard,
    studioBuildGraph,
    shouldRunStudioImplementation,
    failStudioBuild,
    implementationContext,
    awaitingStudioCheckpoint,
    durableStudioBuildSessionId,
    beforeWorkspaceSnapshot,
  };
}
export type AuthorizeImplementationResult = NonNullable<Awaited<ReturnType<typeof authorizeImplementation>>>;
