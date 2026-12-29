import { taskActionInstruction, taskProofArgs } from "../task-action-proof";
import { stackIssues } from "./web-environment";
import { implementationProfile } from "./stack-selection";
import { codingInstructions } from "@/lib/agent-loop/coding-instructions";
import { installationId } from "../gates/dependency-state";
import { localStage } from "../local-stage";
import { onlyStaticHeadingChanged, priorPersistence } from "./display-proof";
import { onlyInstallationLockChanged, timed, type VerifiedCode, type VerifiedDatabase } from "./verification-proof";
import type { ProbePair } from "../studio-gate.service";
import { runClaudeAgentLoop } from "@/lib/claude-sdk-runner";
import { isTurnCancellationRequested } from "@/lib/session-events";
import { diffWorkspaceSnapshots, type ArtifactGate, type StudioBuildCheckpoint } from "@atoms-demo/harness";
import { isLegacyNextWorkspace } from "../legacy-next";
import { publicStudioBuildCheckpoint } from "../studio-build-checkpoint-projection";
import { verifyRepairableStudioBuildGates, verifyStudioWorkspaceBeforeRepair } from "../studio-build-gate-repair";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import { compactStudioPromptText, isStudioMutationOnlyFailure, nextStudioImplementationPrompt, taskNetworkInstruction } from "../studio-implementation-prompts";
import {
  collectStudioToolWritePaths,
  FIVE_HOURS_MS,
  isStudioImplementationRuntimeInterruption,
  isStudioImplementationTransportInterruption,
  resolveStudioImplementationMutationDiff,
  selectStudioImplementationHistory,
  STUDIO_IMPL_MAX_ATTEMPTS,
  studioImplementationMutationIssue,
  studioImplementationRunPolicy,
  waitForPreviewProbeRetry,
} from "../studio-turn-support";
import { captureStudioWorkspaceSnapshot } from "../studio-workspace-snapshot";
import { type AuthorizeImplementationResult } from "./authorize-implementation";

export type StudioImplResult = Awaited<ReturnType<typeof runClaudeAgentLoop>>;

export function createRepairLoop(
  ctx: AuthorizeImplementationResult & {
    repair: { code?: VerifiedCode; verified?: VerifiedDatabase; checkpoint: StudioBuildCheckpoint; latestResult: StudioImplResult | null };
    implementationPriorHistory: ReturnType<typeof selectStudioImplementationHistory>;
  }
) {
  const {
    repair,
    implementationPriorHistory,
    params,
    services,
    runtimeSessionId,
    turnId,
    env,
    responseLanguage,
    send,
    rememberTurnFileDiff,
    emit,
    session,
    workspace,
    beforeWorkspaceSnapshot,
    durableStudioBuildSessionId,
    studioExecutionId,
    studioBuildGraph,
  } = ctx;
  const activeSession = session;
  const taskActions = ctx.approvedPlan?.taskActions ?? ctx.taskActions;
  const needsTaskProof = Boolean(taskProofArgs(taskActions));
  const repairBuildGraph = studioBuildGraph;
  const repairBeforeSnapshot = beforeWorkspaceSnapshot;
  const repairCheckpoint = repair.checkpoint;
  const measure = <T>(stage: string, fn: () => Promise<T>) => timed(services.log, durableStudioBuildSessionId, turnId, stage, fn);
  const verifyCurrentImplementationWorkspace = async (): Promise<{ ok: boolean; issues: string[] }> => {
    repair.verified = undefined;
    repair.code = undefined;
    let synced = true;
    await measure("dependencies", () => services.runtime.syncDependenciesForManifestChange(workspace.sandbox, activeSession, send)).catch((err) => {
      synced = false;
      services.log.warn(`dependency sync during verified impl failed: ${String(err)}`);
    });
    // An unchanged import graph cannot introduce a new package. Historical Vite
    // diagnostics are optional hints, never the authority on current imports.
    const written = repair.checkpoint.afterSnapshot;
    if (synced && written && activeSession.syncedDependencyFingerprint?.startsWith("install:") &&
        await onlyStaticHeadingChanged(repairBeforeSnapshot, written)) {
      void localStage(durableStudioBuildSessionId, "dependencies-log-skipped", 0);
    } else {
      await measure("dependencies-log", () => services.runtime.autoInstallMissingDepsFromNextLog(workspace.sandbox, activeSession, send));
    }
    if (await isTurnCancellationRequested(runtimeSessionId, turnId)) throw new StudioBuildCancelledError();

    const verification = await measure("render", () => services.gates.verifyGeneratedAppRender(workspace.sandbox, activeSession, isLegacyNextWorkspace(repairBeforeSnapshot.files)));
    if (ctx.enforceStack && !synced) return {ok:false, issues:["Required packages could not be synchronized. Restore the selected package versions and installation before retrying."]};
    if (verification.ok) {
      const afterSnapshot = await measure("verify-snapshot", () => captureStudioWorkspaceSnapshot(workspace.sandbox, activeSession.workDir));
      if (ctx.enforceStack && ctx.target) {
        const issues = stackIssues(ctx.target, afterSnapshot.files, ctx.legacyVue, ctx.implementationRequest);
        if (issues.length) return { ok: false, issues };
      }
      const fileDiff = diffWorkspaceSnapshots(repairBeforeSnapshot, afterSnapshot);
      let candidate: VerifiedDatabase | undefined;
      const probes: ProbePair | undefined = needsTaskProof || repairCheckpoint.gates.some(g => g.required && g.gate === "browser") ? { taskActions, collectCover: true, compileFrontend: ctx.enforceStack, restoreAfterReload: ctx.restoreAfterReload, restoreBoard: ctx.restoreBoard } : undefined;
      if (synced && probes && activeSession.buildSessionId === durableStudioBuildSessionId) {
        const prior = await priorPersistence(activeSession, studioExecutionId, repairBeforeSnapshot, afterSnapshot);
        if (prior && await installationId(workspace.sandbox, activeSession.workDir) === activeSession.syncedDependencyFingerprint) {
          probes.previousPersistence = prior;
        }
      }
      const gateVerification = await verifyRepairableStudioBuildGates({
        requiredGates: [...repairCheckpoint.gates.filter((gate) => gate.required).map((gate) => gate.gate as ArtifactGate), ...(needsTaskProof ? ["browser" as const] : [])],
        evaluate: async (gate) => {
          const check = await measure("verify-" + gate, () => services.gates.evaluateStudioBuildGate(
            {
              executionId: studioExecutionId,
              graph: repairBuildGraph,
              gate,
              artifacts: repairCheckpoint.artifacts,
              beforeSnapshot: repairBeforeSnapshot,
              afterSnapshot,
              fileDiff,
            },
            workspace.sandbox,
            activeSession,
            params.message,
            () => isTurnCancellationRequested(runtimeSessionId, turnId),
            undefined, probes
          ));
          if (synced && gate === "code" && check.status === "passed" && activeSession.syncedDependencyFingerprint) {
            repair.code = {
              executionId: studioExecutionId, source: afterSnapshot.id, sandbox: workspace.sandbox,
              sandboxId: activeSession.sandboxId, generation: activeSession.generation, workDir: activeSession.workDir,
              fingerprint: activeSession.syncedDependencyFingerprint, reasons: check.evidence,
            };
          }
          if (synced && gate === "database" && check.status === "passed" && probes?.proof && activeSession.syncedDependencyFingerprint) {
            if (probes.proof.evidence.reusedPersistence) void localStage(durableStudioBuildSessionId, "prior-database-reused", 0);
            candidate = {
              probe: probes.proof, reasons: check.evidence, sandboxId: activeSession.sandboxId,
              generation: activeSession.generation, fingerprint: activeSession.syncedDependencyFingerprint,
            };
          }
          return check;
        },
      });
      if (gateVerification.ok) {
        const original = repair.checkpoint.afterSnapshot;
        if (synced && original && onlyInstallationLockChanged(original, afterSnapshot)) {
          repair.checkpoint = await measure("verified-lock-checkpoint", () =>
            services.studioBuildRuntime.checkpointImplementation(studioExecutionId, durableStudioBuildSessionId, afterSnapshot));
        }
        repair.verified = candidate;
      }
      if (!gateVerification.ok) {
        repair.code = undefined;
        repair.verified = undefined;
        verification.ok = false;
        verification.issues = [...verification.issues, ...gateVerification.issues];
      }
    }
    if (await isTurnCancellationRequested(runtimeSessionId, turnId)) throw new StudioBuildCancelledError();
    return verification;
  };

  const runImplAndVerify = async (
    prompt: string,
    options?: { verifyCurrentWorkspaceFirst?: boolean; previousResult?: StudioImplResult | null }
  ): Promise<StudioImplResult | null> => {
    let result: StudioImplResult | null = options?.previousResult ?? null;
    let currentPrompt = prompt;
    let attempt = 0;
    let lastIssues: string[] = [];
    let lastFailedWorkspaceId: string | null = null;
    let lastFailedIssueSignature: string | null = null;
    const verificationDeadlineMs = Date.now() + FIVE_HOURS_MS;
    const cancellationRequested = () => isTurnCancellationRequested(runtimeSessionId, turnId);

    if (options?.verifyCurrentWorkspaceFirst) {
      send({
        type: "task_progress",
        stage: "verification-running",
        progressState: "running",
        progressId: "verification:restored",
        occurredAt: Date.now(),
      });
      const verification = await verifyStudioWorkspaceBeforeRepair({
        verify: verifyCurrentImplementationWorkspace,
        beforeRetry: () => waitForPreviewProbeRetry(1_500, cancellationRequested),
      });
      const restoredMutation = resolveStudioImplementationMutationDiff({
        beforeSnapshot: repairBeforeSnapshot,
        afterSnapshot: repair.checkpoint?.afterSnapshot ?? null,
        checkpointDiff: repair.checkpoint?.fileDiff ?? [],
        checkpointBeforeSnapshot: repair.checkpoint?.beforeSnapshot ?? null,
      });
      const restoredMutationIssue = studioImplementationMutationIssue(restoredMutation.fileDiff, {
        comparable: restoredMutation.comparable,
        toolWritePaths: collectStudioToolWritePaths(result?.messages ?? []),
      });
      if (restoredMutationIssue) {
        repair.code = undefined;
        repair.verified = undefined;
        verification.ok = false;
        verification.issues = [...verification.issues, restoredMutationIssue];
      }
      if (verification.ok) {
        send({
          type: "task_progress",
          stage: "verification-passed",
          progressState: "completed",
          progressId: "verification:restored",
          occurredAt: Date.now(),
        });
        emit.log("✓ Restored source passed verification without repeating the paid implementation call.\n");
        return (
          result ?? {
            turns: 0,
            stopReason: "end_turn",
            inputTokens: 0,
            outputTokens: 0,
            elapsedMs: 0,
            totalUsd: 0,
            messages: [],
          }
        );
      }
      send({
        type: "task_progress",
        stage: "verification-needs-repair",
        progressState: "completed",
        progressId: "verification:restored",
        occurredAt: Date.now(),
      });
      lastIssues = verification.issues;
      currentPrompt = nextStudioImplementationPrompt({ issues: verification.issues, userRequest: ctx.implementationRequest, restoreBoard: ctx.restoreBoard });
      emit.log(
        "⚠ Restored source still has deterministic verification issues. Starting a focused repair.\n" +
          verification.issues.map((issue) => `- ${issue}`).join("\n") +
          "\n"
      );
    }

    while (Date.now() < verificationDeadlineMs && attempt < STUDIO_IMPL_MAX_ATTEMPTS) {
      if (await cancellationRequested()) {
        return {
          turns: result?.turns ?? 0,
          stopReason: "cancelled",
          inputTokens: result?.inputTokens ?? 0,
          outputTokens: result?.outputTokens ?? 0,
          elapsedMs: result?.elapsedMs ?? 0,
          totalUsd: result?.totalUsd ?? 0,
          messages: result?.messages ?? [],
        };
      }
      const remainingBudgetMs = verificationDeadlineMs - Date.now();
      if (remainingBudgetMs < 60_000) break;
      attempt += 1;
      if (ctx.enforceStack && ctx.target) {
        const profile = implementationProfile(ctx.target, ctx.legacyVue);
        currentPrompt = "Required framework throughout this turn: "+profile.title+". Edit frontend/src/"+profile.file+". "+profile.rule+"\n"+currentPrompt;
      }
      if (needsTaskProof) currentPrompt = taskActionInstruction(taskActions) + currentPrompt;
      if (taskActions?.networkRecovery) currentPrompt = taskNetworkInstruction(responseLanguage) + currentPrompt;
      const mutationOnly = isStudioMutationOnlyFailure(lastIssues);
      const runPolicy = studioImplementationRunPolicy(attempt, { mutationOnly });
      const repairing = !mutationOnly && (attempt > 1 || lastIssues.length > 0);
      const implementationProgressId = repairing ? `repair:${attempt}` : attempt === 1 ? "implementation" : `implementation:${attempt}`;
      const implementationProgressStage = repairing ? "repair-running" : "implementation-running";
      send({
        type: "task_progress",
        stage: implementationProgressStage,
        progressState: "running",
        progressId: implementationProgressId,
        occurredAt: Date.now(),
      });
      let thrownTransportInterruption: unknown = null;
      try {
        repair.verified = undefined;
        result = await measure("model-tools", () => runClaudeAgentLoop(workspace.sandbox, activeSession, currentPrompt, env, send, {
          agentKey: "impl",
          ...(ctx.enforceStack && ctx.target ? { systemPrompt: codingInstructions(implementationProfile(ctx.target, ctx.legacyVue)) } : {}),
          transcriptScopeId: turnId,
          resetTranscriptBeforeRun: repairing,
          requireSourceMutation: true,
          totalBudgetMs: Math.min(FIVE_HOURS_MS, remainingBudgetMs),
          maxTurns: runPolicy.maxTurns,
          // A new substantive request is authoritative and receives no
          // older user action requests. A short confirmation may inherit
          // only the latest assistant proposal it is approving.
          ...(runPolicy.includeConversationContext && implementationPriorHistory.length > 0 ? { priorHistory: implementationPriorHistory } : {}),
          responseLanguage,
          isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
        }));
      } catch (error) {
        if (!isStudioImplementationTransportInterruption(error)) throw error;
        thrownTransportInterruption = error;
        result = {
          turns: result?.turns ?? 0,
          stopReason: "error",
          inputTokens: result?.inputTokens ?? 0,
          outputTokens: result?.outputTokens ?? 0,
          elapsedMs: result?.elapsedMs ?? 0,
          totalUsd: result?.totalUsd ?? 0,
          messages: result?.messages ?? [],
        };
      }
      repair.latestResult = result;
      send({
        type: "task_progress",
        stage: implementationProgressStage,
        progressState: "completed",
        progressId: implementationProgressId,
        occurredAt: Date.now(),
      });

      if (result.stopReason === "sandbox_dead") return result;
      const runtimeInterrupted = isStudioImplementationRuntimeInterruption(result.stopReason);
      if (runtimeInterrupted) {
        services.log.warn(
          {
            event: "studio_agent_runtime_interrupted_before_verification",
            sid: activeSession.sessionId,
            agentKey: "impl",
            stopReason: result.stopReason,
            turns: result.turns,
            elapsedMs: result.elapsedMs,
            ...(thrownTransportInterruption
              ? {
                  transportError: compactStudioPromptText(
                    thrownTransportInterruption instanceof Error ? thrownTransportInterruption.message : String(thrownTransportInterruption),
                    240
                  ),
                }
              : {}),
          },
          "Studio Agent runtime stopped; verifying the durable workspace before deriving build status"
        );
        emit.log("⚠ The coding runtime stopped. Verifying the saved workspace before deciding whether a repair is needed.\n");
      }

      const implementationSnapshot = await measure("implementation-snapshot", () => captureStudioWorkspaceSnapshot(workspace.sandbox, activeSession.workDir));
      repair.checkpoint = await measure("implementation-checkpoint", () => services.studioBuildRuntime.checkpointImplementation(studioExecutionId, durableStudioBuildSessionId, implementationSnapshot));
      const mutationResolution = resolveStudioImplementationMutationDiff({
        beforeSnapshot: repairBeforeSnapshot,
        afterSnapshot: implementationSnapshot,
        checkpointDiff: repair.checkpoint.fileDiff,
        checkpointBeforeSnapshot: repair.checkpoint.beforeSnapshot ?? null,
      });
      const authoritativeFileDiff = mutationResolution.comparable ? mutationResolution.fileDiff : repair.checkpoint.fileDiff;
      await rememberTurnFileDiff(authoritativeFileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })));
      send({ type: "build_graph_state", checkpoint: publicStudioBuildCheckpoint(repair.checkpoint) });

      send({
        type: "task_progress",
        stage: "verification-running",
        progressState: "running",
        progressId: `verification:${attempt}`,
        occurredAt: Date.now(),
      });
      const verification = await verifyStudioWorkspaceBeforeRepair({
        verify: verifyCurrentImplementationWorkspace,
        beforeRetry: () => waitForPreviewProbeRetry(1_500, cancellationRequested),
      });
      const toolWritePaths = collectStudioToolWritePaths(result?.messages ?? []);
      const mutationIssue = studioImplementationMutationIssue(mutationResolution.fileDiff, {
        comparable: mutationResolution.comparable,
        toolWritePaths,
      });
      if (mutationIssue) {
        repair.code = undefined;
        services.log.warn(
          {
            event: "studio_implementation_no_source_change",
            sid: activeSession.sessionId,
            turnId,
            attempt,
            inMemoryDiffCount: mutationResolution.inMemoryDiffCount,
            checkpointDiffCount: mutationResolution.checkpointDiffCount,
            toolWritePaths,
          },
          "Studio implementation produced no current-turn source mutation"
        );
        repair.verified = undefined;
        verification.ok = false;
        verification.issues = [...verification.issues, mutationIssue];
      }
      if (verification.ok) {
        send({
          type: "task_progress",
          stage: "verification-passed",
          progressState: "completed",
          progressId: `verification:${attempt}`,
          occurredAt: Date.now(),
        });
        emit.log(
          runtimeInterrupted
            ? "✓ The saved workspace passed all completion gates despite the runtime interruption. Continuing finalization.\n"
            : "✓ Runtime verification passed: type-check clean, public Preview client scripts load, generated data APIs respond, and no blocking render errors remain.\n"
        );
        return result;
      }
      send({
        type: "task_progress",
        stage: "verification-needs-repair",
        progressState: "completed",
        progressId: `verification:${attempt}`,
        occurredAt: Date.now(),
      });
      lastIssues = verification.issues;
      if (attempt >= STUDIO_IMPL_MAX_ATTEMPTS || Date.now() >= verificationDeadlineMs) break;
      const issueSignature = [...verification.issues].sort().join("\n");
      const failedWorkspaceId = await captureStudioWorkspaceSnapshot(workspace.sandbox, activeSession.workDir)
        .then((snapshot) => snapshot.id)
        .catch(() => null);
      if (failedWorkspaceId && failedWorkspaceId === lastFailedWorkspaceId && issueSignature === lastFailedIssueSignature) {
        throw new Error(
          "Render verification failed again after automatic repair. The same checks still fail on the unchanged workspace.\n" +
            verification.issues.map((issue) => `- ${issue}`).join("\n")
        );
      }
      lastFailedWorkspaceId = failedWorkspaceId;
      lastFailedIssueSignature = issueSignature;

      emit.log(
        `⚠ Render verification failed after impl attempt ${attempt}. Auto-fixing before completion.\n` +
          verification.issues.map((issue) => `- ${issue}`).join("\n") +
          "\n"
      );

      currentPrompt = nextStudioImplementationPrompt({ issues: verification.issues, userRequest: ctx.implementationRequest, restoreBoard: ctx.restoreBoard });
    }

    const reason = attempt >= STUDIO_IMPL_MAX_ATTEMPTS ? `after ${attempt} implementation attempts` : "before the build deadline";
    throw new Error(`Render verification did not pass ${reason}. The app was not marked complete.\n` + lastIssues.map((issue) => `- ${issue}`).join("\n"));
  };
  return runImplAndVerify;
}
