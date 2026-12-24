import { isTurnCancellationRequested } from "@/lib/session-events";
import { type StudioBuildCheckpoint } from "@atoms-demo/harness";
import { boundedStudioCheckpointFailure, publicStudioBuildCheckpoint, sanitizeStudioDiagnostic } from "../studio-build-checkpoint-projection";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import {
  buildImplCompletionSummary,
  completeStudioDraftAfterPersistence,
  extractImplSummary,
  guardStudioCompletionFinalization,
  serializeImplAttemptSummary,
  STUDIO_SANDBOX_MAX_RECOVERIES,
} from "../studio-turn-support";
import { captureStudioWorkspaceSnapshot } from "../studio-workspace-snapshot";
import { type ImplementBuildResult } from "./implement-build";

export async function completeBuild(ctx: ImplementBuildResult) {
  const {
    params,
    services,
    runtimeSessionId,
    turnId,
    userId,
    buildSessionId,
    responseLanguage,
    diagnosticId,
    result,
    recordTurnIncrement,
    send,
    rememberTurnFileDiff,
    emit,
    session,
    workspace,
    buildGraphSession,
    durableStudioBuildSessionId,
    studioExecutionId,
    recoverStudioSandboxWithinTurn,
    finishCancelledStudioBuild,
    settleCancelledStudioBuild,
    derivedAppName,
    derivedAppDescription,
    studioBuildGraph,
    shouldRunStudioImplementation,
    failStudioBuild,
    implResult,
  } = ctx;

  send({
    type: "task_progress",
    stage: "finalization-running",
    progressState: "running",
    progressId: "finalization",
    occurredAt: Date.now(),
  });
  if (shouldRunStudioImplementation) {
    try {
      await services.studioBuildRuntime.completeImplementation(studioExecutionId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await failStudioBuild("implementation-checkpoint-failed", message);
      result.error = message;
      await recordTurnIncrement(buildGraphSession);
      return;
    }
  }
  let implSummary = "";
  let userFacingImplSummary = "";
  if (implResult) {
    try {
      const currentCompletionMessages = implResult.completionText ? [{ role: "assistant", content: [{ type: "text", text: implResult.completionText }] }] : [];
      implSummary = extractImplSummary(currentCompletionMessages, implResult.stopReason ?? "");
      userFacingImplSummary = implResult.completionText ? buildImplCompletionSummary(currentCompletionMessages, responseLanguage) : "";
      if (implSummary) {
        await workspace.sandbox.files.write(`${session.workDir}/.impl-last-summary`, serializeImplAttemptSummary(params.message, implSummary)).catch(() => {});
      }
    } catch {
      // Non-critical — best effort only.
    }
  }
  await services.runtime.syncDependenciesForManifestChange(workspace.sandbox, session, send).catch((err) => {
    services.log.warn(`dependency sync after impl failed: ${String(err)}`);
  });

  let completedFileDiff: Array<{ path: string; action: "Added" | "Edited" | "Deleted"; additions: number; deletions: number }> = [];
  let completedBuildCheckpoint: StudioBuildCheckpoint;
  try {
    completedBuildCheckpoint = await services.studioBuildRuntime.execute({
      executionId: studioExecutionId,
      buildSessionId: durableStudioBuildSessionId,
      graph: studioBuildGraph,
      sandboxId: buildGraphSession.sandboxId,
      workDir: buildGraphSession.workDir,
      captureWorkspace: () => captureStudioWorkspaceSnapshot(workspace.sandbox, buildGraphSession.workDir),
      evaluateGate: (context) =>
        services.gates.evaluateStudioBuildGate(context, workspace.sandbox, buildGraphSession, params.message, () =>
          isTurnCancellationRequested(runtimeSessionId, turnId)
        ),
      isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
      recoverSandbox: (error) => recoverStudioSandboxWithinTurn(error),
      maxSandboxRecoveries: Math.max(0, STUDIO_SANDBOX_MAX_RECOVERIES - workspace.recoveries),
      onCheckpoint: async (checkpoint) => {
        if (await isTurnCancellationRequested(runtimeSessionId, turnId)) return;
        await rememberTurnFileDiff(
          checkpoint.fileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
          { final: checkpoint.status === "completed" || checkpoint.status === "failed" }
        );
        if (checkpoint.status === "failed") {
          services.log.error(
            {
              event: "studio_build_checkpoint_failed",
              sid: buildGraphSession.sessionId,
              buildSessionId: durableStudioBuildSessionId,
              sandboxId: buildGraphSession.sandboxId,
              turnId,
              ...boundedStudioCheckpointFailure(checkpoint),
            },
            "Studio BuildGraph failed"
          );
        }
        send({ type: "build_graph_state", checkpoint: publicStudioBuildCheckpoint(checkpoint) });
      },
    });
  } catch (error) {
    if (error instanceof StudioBuildCancelledError || (await isTurnCancellationRequested(runtimeSessionId, turnId))) {
      await settleCancelledStudioBuild();
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    services.log.error(
      {
        err: error,
        event: "studio_verification_failed",
        diagnosticId,
        sid: session.sessionId,
        turnId,
        error: sanitizeStudioDiagnostic(message),
      },
      "Studio completion verification failed"
    );
    await failStudioBuild("build-graph-execution-failed", message);
    result.error = "Studio completion verification failed. " + sanitizeStudioDiagnostic(message);
    await recordTurnIncrement(session);
    return;
  }
  if (completedBuildCheckpoint.status !== "completed") {
    await rememberTurnFileDiff(
      completedBuildCheckpoint.fileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
      { final: true }
    );
    services.log.error(
      {
        event: "studio_verification_failed",
        diagnosticId,
        sid: session.sessionId,
        turnId,
        checkpointStatus: completedBuildCheckpoint.status,
      },
      "Studio completion verification failed"
    );
    result.error = "Studio completion verification failed. " + sanitizeStudioDiagnostic(completedBuildCheckpoint.error?.message ?? "");
    await recordTurnIncrement(session);
    return;
  }
  if (
    !(await guardStudioCompletionFinalization(
      () => isTurnCancellationRequested(runtimeSessionId, turnId),
      finishCancelledStudioBuild,
      () => services.studioBuildRuntime.claimFinalization(studioExecutionId)
    ))
  ) {
    return;
  }
  completedFileDiff = completedBuildCheckpoint.fileDiff.map(({ path, action, additions, deletions }) => ({
    path,
    action,
    additions,
    deletions,
  }));
  await rememberTurnFileDiff(completedFileDiff, { final: true });

  const completedSession = session;
  emit.phase("archiving", "Saving draft snapshot...");
  try {
    await completeStudioDraftAfterPersistence({
      persist: () =>
        services.snapshots.archiveAndPersistApp(workspace.sandbox, completedSession, {
          status: "DRAFT",
          name: derivedAppName,
          description: derivedAppDescription,
          userId,
          buildSessionId: durableStudioBuildSessionId,
          summary: params.message,
          turnId,
        }),
      onPersisted: (result) => {
        if (!result.snapshotId || !result.size || !result.sourceRevision || !result.contentHash) throw new Error("STUDIO_SNAPSHOT_MISSING");
        ctx.result.source = {
          kind: "snapshot",
          id: result.snapshotId,
          ownerAgentId: result.agentId,
          buildSessionId: durableStudioBuildSessionId,
          revision: result.sourceRevision,
          contentHash: result.contentHash,
          verifiedAt: new Date().toISOString(),
          evidence: "verified-source-change",
        };
        emit.persisted(result.agentId, result.snapshotId, result.name, result.description);
        if (completedFileDiff.length > 0) send({ fileDiff: completedFileDiff });
      },
      onCompleted: async () => {
        await services.studioBuildRuntime.completeFinalization(studioExecutionId);
        result.delivered = true;
        send({
          type: "task_progress",
          stage: "finalization-running",
          progressState: "completed",
          progressId: "finalization",
          occurredAt: Date.now(),
        });
        result.summary =
          userFacingImplSummary ||
          buildImplCompletionSummary(
            [],
            responseLanguage,
            completedFileDiff.map((file) => file.path)
          );
        emit.agentDone("impl", result.summary);
      },
    });
  } catch (e) {
    await services.studioBuildRuntime.releaseFinalization(studioExecutionId).catch(() => {});
    services.log.error({ err: e, sid: session.sessionId }, "DRAFT snapshot failed");
    result.error = "STUDIO_SNAPSHOT_MISSING";
    await recordTurnIncrement(session);
    return;
  }

  // Silent background prebuild — runs npm run build in an isolated copy
  // of the project so the running preview iframe is
  // completely unaffected. Result is cached on the session so the UI
  // can show publish readiness, but deploy still re-runs isolated prep.
  void services.publish.runSilentPrebuild(workspace.sandbox, session, send);
  return true;
}
