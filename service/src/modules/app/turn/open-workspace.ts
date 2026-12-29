import { studioStopSummary } from "./public-events";
import { selectStack, stackNotice } from "./stack-selection";
import { localStage } from "../local-stage";
import { isConfirmedSandboxLoss } from "../studio-sandbox-recovery";
import { STUDIO_PAUSE_ON_TIMEOUT } from "../studio-sandbox-lifetime";
import { runClaudeAgentLoop } from "@/lib/claude-sdk-runner";
import { claimStudioRuntimeAdmission, createSession, markSessionStateIfCurrent, updateSessionRuntime } from "@/lib/e2b-sessions";
import { isTurnCancellationRequested } from "@/lib/session-events";
import { StudioAgentRuntimeError } from "@/lib/studio-agent-runtime";
import { ensureFreshStudioScaffold } from "./fresh-dev-starter";
import { ensureFreshStudioDatabaseBootstrap } from "@/lib/studio-db-bootstrap";
import { prewarmForTurn } from "@/lib/sandbox-warm-pool";
import { requestTurnPlan } from "./turn-plan";
import { StudioTurnCancelledError } from "./planner-answer";
import { isReadOnlyStudioInstruction, requestsStudioClarification, requestsStudioPlanApproval } from "@/lib/studio-instruction-mode";
import { Sandbox } from "e2b";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import { verifyStudioPreviewReadiness, type StudioPreviewReadiness } from "../studio-preview-readiness";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { buildImplCompletionSummary, PREVIEW_DEV_COMMAND } from "../studio-turn-support";
import { STUDIO_ENGINEER_AGENT } from "../studio-plan-gate";
import { type TurnContext } from "./turn-context";

export async function openTurnWorkspace(ctx: TurnContext) {
  const {
    params,
    services,
    runtimeSessionId,
    turnId,
    env,
    restoreFromSid,
    userId,
    buildSessionId,
    normalizedHistory,
    responseLanguage,
    result,
    current,
    recordTurnIncrement,
    send,
    emit,
    terminalOutcome,
    bindStudioSandboxLifetime,
  } = ctx;

  let { session } = current;
  let sandbox: Sandbox;
  const allocation = { pending: false };
  let cancellationEventSent = false;
  const emitCancelled = async (candidate?: Sandbox): Promise<void> => {
    terminalOutcome.status = "cancelled";
    result.summary ??= studioStopSummary(ctx.responseLanguage);
    if (allocation.pending && candidate) {
      await candidate.kill().catch(() => {});
    }
    if (session) {
      await markSessionStateIfCurrent(session.sessionId, "active", session.sandboxId).catch(() => false);
    }
    if (!cancellationEventSent) {
      cancellationEventSent = true;
      send({
        phase: "cancelled",
        message: ctx.responseLanguage === "Chinese" ? "构建已停止。" : "Build stopped.",
        cancelled: true,
      });
    }
  };
  const stopIfCancelled = async (candidate?: Sandbox): Promise<boolean> => {
    if (!(await isTurnCancellationRequested(runtimeSessionId, turnId))) return false;
    await emitCancelled(candidate);
    return true;
  };
  const prewarmStart = performance.now();
  const reportWarm = (stage: string) => {
    services.log.info({ event: "studio_prewarm", stage, turnId });
    void localStage(buildSessionId ?? runtimeSessionId, "prewarm-" + stage, Math.round(performance.now() - prewarmStart));
  };
  let initialPlan: Awaited<ReturnType<typeof requestTurnPlan>> | undefined;
  const createSandboxForTurn = async (warm?: ReturnType<typeof prewarmForTurn>): Promise<Sandbox | null> => {
    if (await stopIfCancelled()) return null;
    if (session) {
      const generation = await claimStudioRuntimeAdmission(
        session.sessionId,
        { ownerKind: "build", ownerId: turnId, generation: (session.generation ?? 0) + 1 },
        session.sandboxId
      );
      if (generation != null) {
        session.generation = generation;
        session.ownerKind = "build";
        session.ownerId = turnId;
      }
    }
    const cold = () => Sandbox.create(env.E2B_TEMPLATE_ID, {
      apiKey: env.E2B_API_KEY,
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
      ...(STUDIO_PAUSE_ON_TIMEOUT ? { lifecycle: { onTimeout: "pause" as const } } : {}),
      envs: {},
    });
    const creation = warm ? warm.take().then(async ready => {
      if (ready) return ready;
      if (await isTurnCancellationRequested(runtimeSessionId, turnId)) return null;
      reportWarm("cold");
      return cold();
    }) : cold();
    let polling = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelled = new Promise<null>((resolve) => {
      const poll = async (): Promise<void> => {
        if (!polling) return;
        try {
          if (await isTurnCancellationRequested(runtimeSessionId, turnId)) {
            resolve(null);
            return;
          }
        } catch {
          // A transient Redis read failure must not abandon an in-flight
          // sandbox allocation; the next poll can still observe Stop.
        }
        timer = setTimeout(() => void poll(), 100);
      };
      void poll();
    });
    let created: Sandbox | null;
    try {
      created = await Promise.race([creation, cancelled]);
    } finally {
      polling = false;
      if (timer) clearTimeout(timer);
    }
    if (!created) {
      // E2B does not expose an AbortSignal for Sandbox.create. Return from
      // the turn immediately, but retain a rejection handler and reap a
      // sandbox that finishes allocating after Stop.
      void creation.then((lateSandbox) => lateSandbox?.kill().catch(() => {})).catch(() => {});
      await emitCancelled();
      return null;
    }
    if (!warm) await created.setTimeout(E2B_MAX_TIMEOUT_MS).catch((error) => {
      services.log.warn({ err: error, sandboxId: created.sandboxId }, "sandbox.setTimeout failed after create");
    });
    allocation.pending = true;
    if (await stopIfCancelled(created)) return null;
    return created;
  };

  if (!session && restoreFromSid && params.message) {
    result.errorCode = "STUDIO_RUNTIME_INTERRUPTED";
    result.error = "The previous environment is unavailable. Reopen Preview to restore saved code without local records.";
    return;
  }

  if (!session && !restoreFromSid && !isReadOnlyStudioInstruction(params.message)) {
    const choice = selectStack(params.message);
    if (!choice.ok) {
      result.unsupportedStack = result.error = stackNotice(choice.reason, responseLanguage);
      emit.agentSpeak("lead", result.error);
      return;
    }
  }

  if (!session) {
    let warm: ReturnType<typeof prewarmForTurn> | undefined;
    let createdSandbox: Sandbox | null;
    try {
      if (params.planBeforeWorkspace && params.message.trim() && !isReadOnlyStudioInstruction(params.message)) {
        if (await stopIfCancelled()) return;
        warm = prewarmForTurn(env, reportWarm);
        const approvalOnly = requestsStudioPlanApproval(params.message) && !requestsStudioClarification(params.message) && !params.planningRetry;
        try {
          initialPlan = await requestTurnPlan(ctx, approvalOnly);
          if (initialPlan.stackSelection?.ok === false) {
            result.unsupportedStack = result.error = initialPlan.summary;
            return;
          }
        } catch (error) {
          if (error instanceof StudioTurnCancelledError) await emitCancelled();
          else result.error = "The plan was not approved. Retry to request a new plan.";
          return;
        }
      }
      emit.phase("creating-sandbox", "Starting sandbox...");
      createdSandbox = await createSandboxForTurn(warm);
    } finally {
      warm?.dispose();
    }
    if (!createdSandbox) return;
    sandbox = createdSandbox;
    bindStudioSandboxLifetime(sandbox);
    const workDir = "/home/user/app";

    if (await stopIfCancelled(sandbox)) return;
    try {
      await ensureFreshStudioScaffold(sandbox, workDir, () => emit.phase("installing-deps", "Preparing Vite and Hono for Preview..."));
      if (await stopIfCancelled(sandbox)) return;
      await sandbox.commands.run(`mkdir -p ${workDir}/.claude`, { timeoutMs: 30_000, requestTimeoutMs: 30_000 });
      await ensureFreshStudioDatabaseBootstrap(sandbox, workDir);
    } catch (error) {
      services.log.error({ err: error, sandboxId: sandbox.sandboxId }, "fresh Studio scaffold and database preflight failed");
      result.error = "Sandbox initialization failed its scaffold or database safety check. Please retry.";
      await sandbox.kill().catch(() => {});
      return;
    }

    emit.phase("starting-preview", "Starting preview...");
    await services.runtime.installPreviewProxyRuntime(sandbox);
    await sandbox.commands.run("rm -f /tmp/preview-dev.log", {
      timeoutMs: 10_000,
      requestTimeoutMs: 15_000,
    });
    sandbox.commands
      .run(PREVIEW_DEV_COMMAND, {
        cwd: workDir,
        background: true,
        timeoutMs: E2B_MAX_TIMEOUT_MS,
        requestTimeoutMs: 30_000,
        envs: {
          DATABASE_URL: `pglite://${workDir}/pgdata`,
        },
      })
      .catch((e) => services.log.error({ err: e }, "preview dev bg error"));

    let previewReadiness: StudioPreviewReadiness = { status: "port-closed" };
    for (let i = 0; i < 90; i++) {
      if (await stopIfCancelled(sandbox)) return;
      previewReadiness = await verifyStudioPreviewReadiness(sandbox, { portAttempts: 1 });
      if (previewReadiness.status === "ready") {
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
      if (await stopIfCancelled(sandbox)) return;
      if (i === 15 || i === 30 || i === 60) {
        const log = await sandbox.commands.run("tail -n 5 /tmp/preview-dev.log 2>/dev/null || echo '(no log yet)'", {
          timeoutMs: 5_000,
          requestTimeoutMs: 15_000,
        });
        const tail = (log.stdout || "").trim().slice(-200);
        emit.phase("starting-preview", `Preview starting... ${i}s${tail ? "\n" + tail : ""}`);
      }
    }

    if (previewReadiness.status !== "ready") {
      const log = await sandbox.commands.run("tail -n 80 /tmp/preview-dev.log 2>/dev/null || echo '(no log)'", { timeoutMs: 5_000, requestTimeoutMs: 15_000 });
      result.error = `Preview failed to become HTTP-ready after 90s (${previewReadiness.status}). Log:\n${log.stdout || "(empty)"}`;
      await sandbox.kill().catch(() => {});
      return;
    }

    const previewUrl = `https://${sandbox.getHost(3000)}`;
    if (await stopIfCancelled(sandbox)) return;
    session = current.session = await createSession({
      sessionId: runtimeSessionId,
      sandboxId: sandbox.sandboxId,
      previewUrl,
      workDir,
      ...(userId ? { userId } : {}),
      ...(buildSessionId ? { buildSessionId } : {}),
      ...(restoreFromSid ? { originSid: restoreFromSid } : {}),
    });
    allocation.pending = false;
    if (await stopIfCancelled(sandbox)) return;
    await services.runtime.refreshSessionDependencyFingerprint(sandbox, session).catch(() => {});

    emit.phase("session-ready", "Sandbox ready. Claude Code starting work...", {
      sessionId: runtimeSessionId,
      previewUrl,
      turn: 0,
    });

    if (restoreFromSid) {
      await markSessionStateIfCurrent(session.sessionId, "restoring", session.sandboxId).catch(() => false);
      emit.phase("restoring", "Restoring published code snapshot...");
      const restoreResult = await services.snapshots.restoreSandboxFromSid(sandbox, restoreFromSid, session, userId);
      if (restoreResult.restored) {
        session.originSid = restoreFromSid;
        if (restoreResult.agentId) {
          send({ type: "agent_persisted", agentId: restoreResult.agentId });
        }
        emit.phase("restored", "Source restored. Claude can continue editing from current code.", {
          sessionId: session.sessionId,
          previewUrl: session.previewUrl,
          appName: restoreResult.appName,
          appDescription: restoreResult.appDescription,
        });
      } else {
        result.error = `Source snapshot restore failed: ${restoreResult.reason ?? "unknown"}. Refusing to continue from a blank template.`;
        await markSessionStateIfCurrent(session.sessionId, "expired", session.sandboxId).catch(() => false);
        return;
      }
      await markSessionStateIfCurrent(session.sessionId, "active", session.sandboxId).catch(() => false);
    }
  } else {
    const connectStart = performance.now();
    let reconnected = false;
    try {
      const connect = () => Sandbox.connect(session!.sandboxId, {
        apiKey: env.E2B_API_KEY, timeoutMs: E2B_MAX_TIMEOUT_MS,
      });
      try {
        sandbox = await connect();
      } catch (error) {
        if (!isConfirmedSandboxLoss(error)) throw error;
        // A failed connect is not proof of deletion. Check the same VM independently.
        await Sandbox.getInfo(session.sandboxId, { apiKey: env.E2B_API_KEY, requestTimeoutMs: 10_000 });
        if (await stopIfCancelled()) return;
        sandbox = await connect();
      }
      void localStage(buildSessionId ?? runtimeSessionId, "workspace-connect", Math.round(performance.now() - connectStart));
      reconnected = true;
      bindStudioSandboxLifetime(sandbox);
      await markSessionStateIfCurrent(session.sessionId, restoreFromSid ? "restoring" : "active", session.sandboxId).catch(() => false);
      emit.phase("session-ready", "Continuing the conversation...", {
        sessionId: session.sessionId,
        previewUrl: session.previewUrl,
        turn: session.turnCount,
      });
      if (restoreFromSid) {
        emit.phase("restoring", "Restoring source snapshot into current sandbox...");
        const restoreResult = await services.snapshots.restoreSandboxFromSid(sandbox, restoreFromSid, session, userId);
        if (restoreResult.restored) {
          session.originSid = restoreFromSid;
          const runtimeUpdated = await updateSessionRuntime(session.sessionId, session.sandboxId, {
            sandboxId: session.sandboxId,
            previewUrl: session.previewUrl,
            workDir: session.workDir,
            state: "active",
            originSid: restoreFromSid,
          });
          if (!runtimeUpdated) throw new StudioBuildCancelledError();
          if (restoreResult.agentId) {
            send({ type: "agent_persisted", agentId: restoreResult.agentId });
          }
          emit.phase("restored", "Source restored. Continuing from current code.", {
            sessionId: session.sessionId,
            previewUrl: session.previewUrl,
            appName: restoreResult.appName,
            appDescription: restoreResult.appDescription,
          });
        } else {
          result.error = `Source snapshot restore failed: ${restoreResult.reason ?? "unknown"}. Refusing to continue from a blank template.`;
          await markSessionStateIfCurrent(session.sessionId, "expired", session.sandboxId).catch(() => false);
          return;
        }
      }
    } catch (error) {
      if (error instanceof StudioBuildCancelledError || reconnected || !isConfirmedSandboxLoss(error)) throw error;
      // A source archive excludes pgdata. Never turn a small edit into a
      // silent switch to an empty database. Preview owns explicit recovery.
      void localStage(buildSessionId ?? runtimeSessionId, "workspace-missing", Math.round(performance.now() - connectStart));
      result.errorCode = "STUDIO_RUNTIME_INTERRUPTED";
      result.error = "The previous sandbox is unavailable. Reopening Preview can restore source only, not local records.";
      return;
    }
  }

  if (!session) {
    throw new Error("session initialization failed");
  }

  if (await stopIfCancelled(sandbox)) return;

  if (!params.message) {
    return;
  }

  // No `which claude` check: the harness path runs the Anthropic SDK
  // server-side (claude-sdk.ts + claude-sdk-runner.ts). The sandbox is
  // only used for tool dispatch (file ops, bash). Claude Code CLI is
  // intentionally no longer installed in the E2B template — removing
  // this check lets harness proceed without a CLI dependency.
  emit.phase("invoking-claude", "Invoking Claude Code...");

  if (isReadOnlyStudioInstruction(params.message)) {
    emit.agentEnter(STUDIO_ENGINEER_AGENT, "Inspecting the current project without changing files");
    try {
      const inspectionResult = await runClaudeAgentLoop(sandbox, session, params.message, env, send, {
        agentKey: "impl",
        toolNames: ["Read", "Glob", "Grep"],
        systemPrompt:
          "You are openAtom inspecting an existing generated app in /home/user/app. This is a strictly read-only turn. " +
          "Use only Read, Glob, and Grep when needed. Never write, edit, install, run commands, or claim that files changed. " +
          "Answer the user's exact question, preserve factual values exactly, use concise Markdown, and finish with a clear user-facing result.",
        ...(normalizedHistory.length > 0 ? { priorHistory: normalizedHistory } : {}),
        responseLanguage,
        isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
      });
      if (inspectionResult.stopReason === "cancelled") {
        terminalOutcome.status = "cancelled";
        result.summary = studioStopSummary(ctx.responseLanguage, true);
        send({
          phase: "cancelled",
          message: "Inspection stopped.",
          cancelled: true,
        });
        await markSessionStateIfCurrent(session.sessionId, "active", session.sandboxId).catch(() => false);
        await recordTurnIncrement(session);
        return;
      }
      if (inspectionResult.stopReason !== "end_turn") {
        throw new Error("The read-only inspection did not complete. Please retry.");
      }
      emit.agentDone("impl", buildImplCompletionSummary(inspectionResult.messages, responseLanguage));
      await recordTurnIncrement(session);
      return;
    } catch (error) {
      if (error instanceof StudioAgentRuntimeError && error.code === "MODEL_PROVIDER_UNAVAILABLE") {
        result.error = "MODEL_PROVIDER_UNAVAILABLE";
        result.errorCode = "MODEL_PROVIDER_UNAVAILABLE";
      } else if (error instanceof StudioAgentRuntimeError && error.code === "INSUFFICIENT_BALANCE") {
        result.error = "The model service is out of credit.";
        result.errorCode = "QUOTA_INSUFFICIENT";
      } else if (error instanceof StudioAgentRuntimeError && error.code === "MODEL_RUNTIME_INTERRUPTED") {
        result.error = "The coding runtime ended before the task finished.";
        result.errorCode = "STUDIO_RUNTIME_INTERRUPTED";
      } else {
        result.error = error instanceof Error ? error.message : String(error);
      }
      await recordTurnIncrement(session);
      return;
    }
  }

  const workspace = { sandbox, recoveries: 0 };
  return { ...ctx, initialPlan, session, allocation, emitCancelled, createSandboxForTurn, workspace };
}
export type OpenTurnWorkspaceResult = NonNullable<Awaited<ReturnType<typeof openTurnWorkspace>>>;
