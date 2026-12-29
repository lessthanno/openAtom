import { isStudioImplementationTransportInterruption } from "./implementation-policy";
import { installEnvironment } from "./web-environment";
import { webStacks } from "./stack-selection";
import { progressStarter } from "./progress-starter";
import { taskSyncPath, taskSyncSource } from "./task-sync-starter";
import type { VerifiedCode, VerifiedDatabase } from "./verification-proof";
import { isTurnCancellationRequested } from "@/lib/session-events";
import { StudioAgentRuntimeError } from "@/lib/studio-agent-runtime";
import { type StudioBuildCheckpoint } from "@atoms-demo/harness";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import { isLegacyNextWorkspace } from "../legacy-next";
import { buildStudioImplementationPrompt } from "../studio-implementation-prompts";
import { isStudioSandboxLifecycleError } from "../studio-sandbox-recovery";
import { implAttemptSummaryForRequest, selectStudioImplementationHistory } from "../studio-turn-support";
import { STUDIO_ENGINEER_AGENT } from "../studio-plan-gate";
import { type AuthorizeImplementationResult } from "./authorize-implementation";
import { type StudioImplResult, createRepairLoop } from "./repair-loop";

export async function implementBuild(ctx: AuthorizeImplementationResult) {
  const {
    params,
    services,
    runtimeSessionId,
    turnId,
    normalizedHistory,
    result,
    recordTurnIncrement,
    emit,
    session,
    workspace,
    messageForClaude,
    isBugFixIteration,
    recoverStudioSandboxWithinTurn,
    directPatchMode,
    settleCancelledStudioBuild,
    engineerSkillMd,
    awaitingStudioCheckpoint,
    specShrinkageBlocked,
    persistenceRequired,
    shouldRunStudioImplementation,
    failStudioBuild,
    implementationContext,
  } = ctx;

  // Direct patches keep their source-derived brief in memory. For a
  // planned build, the shrinkage guard may also restore the existing
  // spec, in which case the original workspace file stays authoritative.
  if (!directPatchMode && engineerSkillMd.trim() && !specShrinkageBlocked) {
    try {
      const cleaned = engineerSkillMd
        .replace(/^```(?:markdown)?\s*/i, "")
        .replace(/```\s*$/i, "")
        .trim();
      await workspace.sandbox.files.write(`${session.workDir}/SKILL.md`, cleaned);
    } catch (e) {
      services.log.warn(`write SKILL.md failed: ${String(e)}`);
    }
  }

  if (shouldRunStudioImplementation) {
    emit.agentEnter(STUDIO_ENGINEER_AGENT);
  }

  // Same rationale as the SKILL.md-based iteration detection above:
  // existingSkillMd truthiness (loaded from sandbox this turn) is the
  // reliable signal, not SessionRecord.turnCount.
  const isIterationImpl = directPatchMode;

  // In iteration mode, reuse a previous attempt only when it was
  // produced for this exact request. An unscoped/older summary may
  // describe a superseded failed turn and must never become executable.
  let lastImplSummary = "";
  if (isIterationImpl) {
    try {
      const raw = await workspace.sandbox.files.read(`${session.workDir}/.impl-last-summary`).catch(() => "");
      if (typeof raw === "string" && raw.trim()) {
        lastImplSummary = implAttemptSummaryForRequest(raw, params.message);
      }
    } catch {
      // No summary yet (first iteration or sandbox was recreated).
    }
  }

  const { target, frontend } = ctx;
  const taskNetwork = ctx.taskActions?.networkRecovery === true;
  const starter = (target==="react" || target==="vue") && ctx.restoreBoard && !directPatchMode && !ctx.existingDeliveryManifestText
    ? progressStarter(ctx.beforeWorkspaceSnapshot.files, target==="vue") : [];
  const seed = async () => {
    const write = async (files: {path: string; data: string}[]) => {
      if (files.length) await workspace.sandbox.files.write(files.map(({ path, data }) => ({ path: session.workDir + "/" + path, data })));
    };
    if (frontend.length) {
      await installEnvironment(workspace.sandbox.files, session.workDir, frontend, ctx.beforeWorkspaceSnapshot.files,
        () => services.runtime.syncDependenciesForManifestChange(workspace.sandbox, session, ctx.send, "bootstrap"));
    }
    await write(starter);
    if (taskNetwork && target && !directPatchMode && !ctx.existingDeliveryManifestText &&
        !ctx.beforeWorkspaceSnapshot.files.some(file => file.path === taskSyncPath) &&
        !await workspace.sandbox.files.exists(session.workDir + "/" + taskSyncPath)) {
      await write([{ path: taskSyncPath, data: taskSyncSource }]);
    }
  };
  const implPrompt = buildStudioImplementationPrompt({
    target, legacyVue: ctx.legacyVue,
    progressStarter: starter.length > 0,
    taskNetwork,
    legacyNext: isLegacyNextWorkspace(ctx.beforeWorkspaceSnapshot.files),
    lastImplSummary,
    persistenceRequired,
    restoreAfterReload: ctx.restoreAfterReload,
    restoreBoard: ctx.restoreBoard,
    directPatchMode,
    isBugFixIteration,
    messageForClaude,
    userMessage: ctx.implementationRequest,
    implementationContext,
  });

  const implementationPriorHistory = selectStudioImplementationHistory(params.message, normalizedHistory);

  let implResult: StudioImplResult | null = null;
  const repair: { code?: VerifiedCode; verified?: VerifiedDatabase; checkpoint: StudioBuildCheckpoint; latestResult: StudioImplResult | null } = { checkpoint: awaitingStudioCheckpoint, latestResult: null };
  const runImplAndVerify = createRepairLoop({ ...ctx, repair, implementationPriorHistory });
  try {
    if (shouldRunStudioImplementation) {
      try {
        if (target) emit.log("Preview environment: Vite + " + webStacks[target].title + " / Node Hono.\n");
        await seed();
        implResult = await runImplAndVerify(implPrompt);
      } catch (error) {
        if (!isStudioSandboxLifecycleError(error)) throw error;
        const resumeFromDurableSource = Boolean(repair.checkpoint?.afterSnapshot);
        await recoverStudioSandboxWithinTurn(error);
        if (!resumeFromDurableSource) await seed();
        implResult = await runImplAndVerify(implPrompt, {
          verifyCurrentWorkspaceFirst: resumeFromDurableSource,
          previousResult: repair.latestResult,
        });
      }
    }
  } catch (e) {
    if (e instanceof StudioBuildCancelledError || (await isTurnCancellationRequested(runtimeSessionId, turnId))) {
      await settleCancelledStudioBuild();
      return;
    }
    if (e instanceof StudioAgentRuntimeError && e.code === "INSUFFICIENT_BALANCE") {
      result.error = "The model service is out of credit.";
      result.errorCode = "QUOTA_INSUFFICIENT";
      await failStudioBuild("implementation-insufficient-balance", "Implementation stopped because the model service is out of credit.");
      await recordTurnIncrement(session);
      return;
    }
    if (e instanceof StudioAgentRuntimeError && e.code === "MODEL_PROVIDER_UNAVAILABLE") {
      result.error = "MODEL_PROVIDER_UNAVAILABLE";
      result.errorCode = "MODEL_PROVIDER_UNAVAILABLE";
      await failStudioBuild("implementation-provider-unavailable", "Implementation stopped because the model provider was unavailable.");
      await recordTurnIncrement(session);
      return;
    }
    if (e instanceof StudioAgentRuntimeError && e.code === "MODEL_RUNTIME_INTERRUPTED") {
      if (!repair.checkpoint?.afterSnapshot || !isStudioImplementationTransportInterruption(e)) {
        result.error = "The coding runtime ended before the task finished.";
        result.errorCode = "STUDIO_RUNTIME_INTERRUPTED";
        await failStudioBuild("implementation-runtime-interrupted", result.error);
        await recordTurnIncrement(session);
        return;
      }
      try {
        implResult = await runImplAndVerify(implPrompt, {
          verifyCurrentWorkspaceFirst: true,
          previousResult: repair.latestResult,
        });
      } catch (resumeError) {
        if (resumeError instanceof StudioBuildCancelledError || (await isTurnCancellationRequested(runtimeSessionId, turnId))) {
          await settleCancelledStudioBuild();
          return;
        }
        result.error = "The coding runtime ended before the task finished.";
        result.errorCode = "STUDIO_RUNTIME_INTERRUPTED";
        await failStudioBuild("implementation-runtime-interrupted", result.error);
        await recordTurnIncrement(session);
        return;
      }
    } else {
      const implementationError = e instanceof Error ? e.message : String(e);
      result.error = implementationError;
      await failStudioBuild("implementation-failed", implementationError);
      await recordTurnIncrement(session);
      return;
    }
  }
  if (implResult?.stopReason === "cancelled") {
    await settleCancelledStudioBuild();
    return;
  }
  if (implResult?.stopReason === "sandbox_dead") {
    if (await isTurnCancellationRequested(runtimeSessionId, turnId)) {
      await settleCancelledStudioBuild();
      return;
    }
    let autoRecovered = false;
    try {
      const resumeFromDurableSource = Boolean(repair.checkpoint?.afterSnapshot);
      await recoverStudioSandboxWithinTurn(new Error("E2B sandbox was reaped"));
      if (!resumeFromDurableSource) await seed();
      autoRecovered = true;
      implResult = await runImplAndVerify(implPrompt, {
        verifyCurrentWorkspaceFirst: resumeFromDurableSource,
        previousResult: repair.latestResult,
      });
    } catch (rebuildErr) {
      if (rebuildErr instanceof StudioBuildCancelledError || (await isTurnCancellationRequested(runtimeSessionId, turnId))) {
        await settleCancelledStudioBuild();
        return;
      }
      services.log.error({ err: rebuildErr }, "sandbox_dead auto-rebuild failed");
    }
    if (await isTurnCancellationRequested(runtimeSessionId, turnId)) {
      await settleCancelledStudioBuild();
      return;
    }
    if (!autoRecovered || implResult?.stopReason === "sandbox_dead") {
      emit.agentSpeak("impl", "⚠ Sandbox lost and auto-recovery failed. Please refresh and click Reopen to continue from the last snapshot.");
      result.error = "E2B sandbox was evicted and auto-recovery failed. Reopen to resume from the last snapshot.";
      await failStudioBuild("sandbox-unavailable", result.error);
      // No consumeQuota call — already-issued LLM calls are
      // sitting as PENDING rows in `llm_charges` and will be
      // settled by the reconcile worker independent of this
      // exit path.
      await recordTurnIncrement(session);
      return;
    }
  }
  if (implResult?.stopReason === "cancelled") {
    await settleCancelledStudioBuild();
    return;
  }

  return { ...ctx, implResult, verifiedDatabase: repair.verified, verifiedCode: repair.code };
}
export type ImplementBuildResult = NonNullable<Awaited<ReturnType<typeof implementBuild>>>;
