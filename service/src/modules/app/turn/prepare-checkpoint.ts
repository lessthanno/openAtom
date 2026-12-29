import { initialScope, recoverScope, type RecoveryScope, type ScopedCheckpoint } from "./recovery-scope";
import { requestsStudioClarification, requestsStudioPlanApproval } from "@/lib/studio-instruction-mode";
import { StudioTurnCancelledError } from "./planner-answer";
import { requestTurnPlan } from "./turn-plan";
import { confirmSandboxLoss } from "../studio-sandbox-recovery";
import { BROWSER_DELIVERY_RUNNER_PATH } from "@/lib/browser-delivery-gate";
import { BROWSER_DELIVERY_GATE_SOURCE } from "../browser-delivery-gate-source";
import { migrateStudioScaffoldLayout } from "@/lib/studio-scaffold-layout";
import { isTurnCancellationRequested } from "@/lib/session-events";
import { createAwaitingRuntimeCheckpoint, createStudioBuildGraph, diffWorkspaceSnapshots, type WorkspaceSnapshot } from "@atoms-demo/harness";
import { boundedStudioCheckpointFailure, publicStudioBuildCheckpoint } from "../studio-build-checkpoint-projection";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import { shouldUseStudioDirectPatchMode, STUDIO_SANDBOX_MAX_RECOVERIES } from "../studio-turn-support";
import { captureStudioWorkspaceSnapshot } from "../studio-workspace-snapshot";
import { type OpenTurnWorkspaceResult } from "./open-workspace";

export async function prepareBuildCheckpoint(ctx: OpenTurnWorkspaceResult) {
  const {
    params,
    services,
    runtimeSessionId,
    turnId,
    restoreFromSid,
    userId,
    buildSessionId,
    result,
    recordTurnIncrement,
    send,
    rememberTurnFileDiff,
    emit,
    terminalOutcome,
    session,
    allocation,
    emitCancelled,
    createSandboxForTurn,
    workspace,
  } = ctx;

  // Stop before scaffold migrations, resume shortcuts, or any coding tools.
  // Only the current turn's server-side decision can open this gate.
  let approvedPlan = ctx.initialPlan;
  const clarifyFirst = requestsStudioClarification(params.message) || Boolean(params.planningRetry);
  if (!approvedPlan && (clarifyFirst || requestsStudioPlanApproval(params.message))) {
    try {
      approvedPlan = await requestTurnPlan(ctx, !clarifyFirst);
      if (approvedPlan.stackSelection?.ok === false) {
        result.unsupportedStack = result.error = approvedPlan.summary;
        return;
      }
      if (await isTurnCancellationRequested(runtimeSessionId, turnId)) throw new StudioTurnCancelledError();
    } catch (error) {
      if (error instanceof StudioTurnCancelledError) {
        await emitCancelled();
      } else {
        result.error = "The plan was not approved. Retry to request a new plan.";
        await recordTurnIncrement(session);
      }
      return;
    }
  }
  await workspace.sandbox.files.write(BROWSER_DELIVERY_RUNNER_PATH, BROWSER_DELIVERY_GATE_SOURCE);
  await migrateStudioScaffoldLayout(workspace.sandbox, session.workDir).catch(() => {
    services.log.warn({ turnId }, "Could not migrate the legacy template. The render gate will check it.");
  });
  let messageForClaude = params.message;
  // Full existing SKILL.md — passed to harness `orchestrate({ existingSkillMd })`
  // below so Planner enters iteration mode (minimal roster, keeps slug/name)
  // and Engineer edits in place instead of authoring a brand-new spec.
  // Undefined on first turn or when SKILL.md is missing.
  let existingSkillMd: string | undefined;
  const persistedStudioResume = await services.snapshots.loadPersistedStudioResumeData(session.sessionId).catch((error) => {
    services.log.warn(`loadPersistedStudioResumeData failed: ${String(error)}`);
    return { prompt: null, runtimeState: null };
  });
  if (persistedStudioResume.prompt) {
    messageForClaude = `${persistedStudioResume.prompt}\n\n### CURRENT USER MESSAGE\n${messageForClaude}`;
  }
  // Iteration detection: SessionRecord.turnCount is reset to 0 on every
  // sandbox create/reopen (e2b-sessions.ts), so it's useless as an
  // iteration signal — a user returning to a 5-turn-old app after the
  // sandbox was reaped would appear as turnCount=0 and get treated as a
  // fresh build. SKILL.md, however, is absent from webapp-scaffold and
  // only appears after the Engineer persona writes it (or after
  // restoreSandboxFromSid untars a prior snapshot). Its presence is the
  // reliable signal that this sandbox carries prior work.
  try {
    const skillRaw = await workspace.sandbox.files.read(`${session.workDir}/SKILL.md`).catch(() => "");
    const skillText = (typeof skillRaw === "string" ? skillRaw : "").trim();
    if (skillText) {
      existingSkillMd = skillText;
      const lines = skillText.split("\n");
      const head = lines.slice(0, 60).join("\n");
      const truncated = lines.length > 60 ? `\n…(${lines.length - 60} more lines)` : "";
      messageForClaude =
        "[CONTEXT — iterating on an existing app]\n" +
        "The user is iterating on an EXISTING app, NOT starting fresh. " +
        "Treat their message as a MODIFICATION request to what's described below. " +
        "Do NOT re-pick a product type or invent a new domain unless the user " +
        "explicitly asks for a new product.\n\n" +
        "### Current SKILL.md (the spec the existing app was built from):\n" +
        "```\n" +
        head +
        truncated +
        "\n```\n\n" +
        "### USER MESSAGE:\n" +
        params.message +
        "\n\n[END CONTEXT] Plan and build the smallest set of changes needed to fulfill the user's message on top of the existing app.";
    }
  } catch (e) {
    services.log.warn(`follow-up context inject failed: ${String(e)}`);
  }

  const errorKeywords = /bug|error|broken|wrong|fix|check|crash|fail/i;
  const isBugFixIteration = Boolean(existingSkillMd) && errorKeywords.test(params.message);
  // Only inject a diagnostic snapshot when there's actually an app in the
  // sandbox worth diagnosing — use the same SKILL.md signal as iteration
  // detection (turnCount resets on reopen and is unreliable here).
  if (isBugFixIteration) {
    try {
      // tsc --noEmit catches the class of bugs curl-against-SSR misses:
      // "Cannot find module '@/components/PriceChart'", type mismatches in
      // client components, missing imports, etc. 20s budget is tight but
      // webapp-scaffold is small; head -80 keeps the injected context
      // under ~4KB so it doesn't blow the Claude prompt budget.
      const [log, pageCheck, files, typeCheck] = await Promise.all([
        workspace.sandbox.commands.run("tail -n 40 /tmp/preview-dev.log 2>/dev/null || echo '(no log)'", {
          timeoutMs: 10_000,
          requestTimeoutMs: 15_000,
        }),
        workspace.sandbox.commands.run(
          "curl -sS -o /tmp/page.html -w 'HTTP %{http_code}' http://localhost:3000/ 2>/dev/null; " +
            "echo ''; grep -iE 'error|exception|failed|undefined|cannot' /tmp/page.html 2>/dev/null | head -10 || echo '(no visible errors in HTML)'",
          { timeoutMs: 15_000, requestTimeoutMs: 20_000 }
        ),
        workspace.sandbox.commands.run(`ls ${session.workDir}/backend/src/ 2>/dev/null | head -20 || echo '(no backend dir)'`, {
          timeoutMs: 5_000,
          requestTimeoutMs: 10_000,
        }),
        workspace.sandbox.commands.run(
          `cd ${session.workDir} && ` + `npx --no-install tsc --noEmit --pretty false 2>&1 | head -80 || echo '(tsc unavailable or ok)'`,
          { timeoutMs: 30_000, requestTimeoutMs: 45_000 }
        ),
      ]);
      const tcStdout = (typeCheck.stdout || "").trim();
      const tcBlock =
        tcStdout && !/^\(tsc unavailable or ok\)$/.test(tcStdout)
          ? "\n```\n\n### TypeScript diagnostics (tsc --noEmit, first 80 lines — catches client-side module/type errors curl can't see):\n```\n" + tcStdout
          : "";
      messageForClaude =
        "[AUTOMATED DIAGNOSTIC — user reported an issue. Here's the sandbox state at this moment.]\n\n" +
        "### /tmp/preview-dev.log (last 40 lines):\n```\n" +
        (log.stdout || "(empty)").slice(-2000) +
        "\n```\n\n### Main page fetch:\n```\n" +
        (pageCheck.stdout || "(empty)").slice(-1500) +
        "\n```\n\n### API routes present:\n```\n" +
        (files.stdout || "(empty)").slice(-500) +
        tcBlock +
        "\n```\n\n### USER MESSAGE (with build context if any):\n" +
        messageForClaude +
        "\n\n[END DIAGNOSTIC] Analyze the logs + page fetch + tsc output above before guessing. If tsc shows 'Cannot find module' or type errors, fix those first — they usually explain a blank/stuck UI.";
    } catch (e) {
      services.log.error({ err: e }, "diagnostic snapshot failed");
    }
  }

  const buildGraphSession = session;
  if (!buildGraphSession) throw new Error("Studio BuildGraph requires an active E2B session");
  let beforeWorkspaceSnapshot: WorkspaceSnapshot | null = null;
  try {
    [beforeWorkspaceSnapshot] = await Promise.all([
      captureStudioWorkspaceSnapshot(workspace.sandbox, buildGraphSession.workDir),
      services.runtime.inspectReconnectedDependencies?.(workspace.sandbox, buildGraphSession),
    ]);
  } catch (error) {
    services.log.warn({ err: error, sid: session.sessionId, turnId }, "failed to capture Studio turn start snapshot");
  }
  const existingDeliveryManifestText = await workspace.sandbox.files
    .read(`${buildGraphSession.workDir}/.atoms-delivery.json`, { format: "text" })
    .then((value) => (typeof value === "string" ? value : ""))
    .catch(() => "");
  emit.phase("invoking-harness", "Invoking Harness in-process (SDK planner/personas)...");

  const workDirForSkill = session.workDir ?? "/home/user/app";
  const durableStudioBuildSessionId = buildSessionId ?? session.buildSessionId ?? null;
  const studioExecutionId = `studio:${durableStudioBuildSessionId ?? session.sessionId}:${turnId}`;

  const recoverStudioSandboxWithinTurn = async (reason: unknown): Promise<void> => {
    if (workspace.recoveries >= STUDIO_SANDBOX_MAX_RECOVERIES) throw reason;
    if (await isTurnCancellationRequested(runtimeSessionId, turnId)) throw new StudioBuildCancelledError();
    if (!(await confirmSandboxLoss(() => workspace.sandbox.getInfo({ requestTimeoutMs: 10_000 })))) {
      throw new Error("Preview connection interrupted. Retry to reconnect to the same sandbox and keep its data.");
    }
    // An existing build must not be verified against a fresh, empty database.
    if (params.session || restoreFromSid || buildGraphSession.originSid) {
      throw new Error("The previous sandbox is unavailable. Reopen Preview before editing.");
    }
    const recoveryRef = durableStudioBuildSessionId ?? buildGraphSession.originSid ?? restoreFromSid;
    if (!recoveryRef) throw new Error("Studio sandbox recovery has no durable source reference.");
    workspace.recoveries += 1;
    emit.phase("restoring", `Preview runtime was recycled. Restoring saved source (${workspace.recoveries}/${STUDIO_SANDBOX_MAX_RECOVERIES})...`);
    const rebuilt = await services.snapshots.rebuildTurnSandboxFromDurableSource({
      createSandbox: createSandboxForTurn,
      session: buildGraphSession,
      restoreRef: recoveryRef,
      userId,
      isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
    });
    if ("cancelled" in rebuilt) throw new StudioBuildCancelledError();
    if ("failed" in rebuilt) throw new Error(`Studio sandbox source restore failed: ${rebuilt.failed}`);
    allocation.pending = false;
    workspace.sandbox = rebuilt.sandbox;
    emit.phase("restored", "Saved source and Preview are back. Rechecking this build...", {
      sessionId: buildGraphSession.sessionId,
      previewUrl: buildGraphSession.previewUrl,
      turn: buildGraphSession.turnCount,
    });
  };
  // Any follow-up turn (i.e. an existing SKILL.md proves the app was
  // already planned + built once) goes straight to coder/impl. Re-running
  // the Planner + Engineer for "add a button" / "change the color" /
  // "another idea" wastes turns, risks rewriting working files, and was
  // surprising users who expected an in-place patch. The previous
  // `isBugFixIteration` keyword gate (`/bug|error|fix|broken|.../i`) only
  // caught explicit bug-fix wording and missed everything else.
  // Diagnostic snapshot injection above still uses `isBugFixIteration`,
  // so error reports keep getting the tsc/logs/HTML triage payload.
  const directPatchMode = shouldUseStudioDirectPatchMode({ existingSkillMd, deliveryManifestText: existingDeliveryManifestText });
  if (!durableStudioBuildSessionId || !beforeWorkspaceSnapshot) {
    result.error = !durableStudioBuildSessionId
      ? "Studio BuildGraph requires a durable BuildSession before planning."
      : "Studio BuildGraph could not capture the required before-workspace snapshot.";
    await recordTurnIncrement(session);
    return;
  }
  // Persist a recoverable source boundary before the first provider call.
  // Planner/Engineer may fail before emitting a BuildGraph checkpoint;
  // without this provisional checkpoint the first build has no durable
  // source at all and Preview recovery can only loop on NO_SNAPSHOT.
  const recoveryGraph = createStudioBuildGraph({
    intent: messageForClaude.slice(0, 200) || "Continue the existing Studio build",
    productType: "web",
    changeMode: directPatchMode ? "iterate" : "create",
    roster: [
      { personaKey: "planner", mission: directPatchMode ? "Reuse the persisted build contract" : "Define the build contract" },
      ...(!directPatchMode ? ([{ personaKey: "designer", mission: "Define the interface direction" }] as const) : []),
      { personaKey: "frontend", mission: "Implement the user-facing surface" },
      { personaKey: "integrator", mission: "Connect implementation artifacts" },
      { personaKey: "verifier", mission: "Verify acceptance and completion gates" },
    ],
    constraints: [],
    acceptanceCriteria: ["The generated app passes code and browser completion gates"],
    riskFlags: [],
  });
  let previousScope: RecoveryScope | undefined;
  try {
    if (!approvedPlan && !params.planningRetry && !persistedStudioResume.runtimeState?.pendingQuestion &&
        (directPatchMode || persistedStudioResume.runtimeState?.messages?.length || persistedStudioResume.runtimeState?.toolArtifacts?.length)) {
      const prior = await recoverScope(services.prisma, durableStudioBuildSessionId, studioExecutionId, params.message);
      if (prior === "unsettled") {
        result.error = "The previous implementation has an unsettled outcome. Reopen its saved turn before starting another model call.";
        return;
      }
      previousScope = prior;
    }
    const prepared = await services.studioBuildRuntime.prepare(
      durableStudioBuildSessionId,
      {
        ...createAwaitingRuntimeCheckpoint(recoveryGraph, studioExecutionId, []),
        ...(approvedPlan && !directPatchMode ? { studioScope: initialScope(params.message, approvedPlan) } : {}),
      },
      beforeWorkspaceSnapshot
    );
    previousScope = (prepared as ScopedCheckpoint)?.studioScope ?? previousScope;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    await recordTurnIncrement(session);
    return;
  }
  const persistStudioFailureCheckpoint = async (code: string, message: string): Promise<void> => {
    result.error = message;
    terminalOutcome.status = "failed";
    let afterSnapshot: WorkspaceSnapshot | undefined;
    try {
      afterSnapshot = await captureStudioWorkspaceSnapshot(workspace.sandbox, buildGraphSession.workDir);
    } catch (snapshotError) {
      services.log.warn({ err: snapshotError, sid: buildGraphSession.sessionId, turnId }, "failed to capture Studio failure snapshot");
    }
    const checkpoint = await services.studioBuildRuntime
      .fail(studioExecutionId, durableStudioBuildSessionId, { code, message }, afterSnapshot)
      .catch((checkpointError) => {
        services.log.error({ err: checkpointError, sid: buildGraphSession.sessionId, turnId }, "failed to persist Studio failure checkpoint");
        return null;
      });
    if (!checkpoint) {
      if (afterSnapshot) {
        await rememberTurnFileDiff(diffWorkspaceSnapshots(beforeWorkspaceSnapshot, afterSnapshot), { final: true }).catch((projectionError) => {
          services.log.error({ err: projectionError, sid: buildGraphSession.sessionId, turnId }, "failed to persist fallback Studio terminal file projection");
          return false;
        });
      }
      return;
    }
    await rememberTurnFileDiff(
      checkpoint.fileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
      { final: true }
    );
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
    send({ type: "build_graph_state", checkpoint: publicStudioBuildCheckpoint(checkpoint) });
  };
  const finishCancelledStudioBuild = async (): Promise<boolean> => {
    let afterSnapshot: WorkspaceSnapshot | undefined;
    try {
      afterSnapshot = await captureStudioWorkspaceSnapshot(workspace.sandbox, buildGraphSession.workDir);
    } catch (snapshotError) {
      services.log.warn({ err: snapshotError, sid: buildGraphSession.sessionId, turnId }, "failed to capture cancelled Studio snapshot");
    }
    const cancellation = await services.studioBuildRuntime.cancel(studioExecutionId, durableStudioBuildSessionId, afterSnapshot).catch((checkpointError) => {
      services.log.error({ err: checkpointError, sid: buildGraphSession.sessionId, turnId }, "failed to persist cancelled Studio terminal state");
      return { disposition: "missing" as const };
    });
    if (cancellation.disposition !== "cancelled") return false;
    if (cancellation.checkpoint) {
      await rememberTurnFileDiff(
        cancellation.checkpoint.fileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
        { final: true }
      );
      send({ type: "build_graph_state", checkpoint: publicStudioBuildCheckpoint(cancellation.checkpoint) });
    }
    await emitCancelled();
    return true;
  };
  const settleCancelledStudioBuild = async (): Promise<void> => {
    if (!(await finishCancelledStudioBuild())) await emitCancelled();
  };

  return {
    ...ctx,
    messageForClaude,
    existingSkillMd,
    persistedStudioResume,
    isBugFixIteration,
    buildGraphSession,
    beforeWorkspaceSnapshot,
    existingDeliveryManifestText,
    workDirForSkill,
    approvedPlan,
    previousScope,
    durableStudioBuildSessionId,
    studioExecutionId,
    recoverStudioSandboxWithinTurn,
    directPatchMode,
    persistStudioFailureCheckpoint,
    finishCancelledStudioBuild,
    settleCancelledStudioBuild,
  };
}
export type PrepareBuildCheckpointResult = NonNullable<Awaited<ReturnType<typeof prepareBuildCheckpoint>>>;
