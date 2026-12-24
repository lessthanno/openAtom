import { isConfirmedSandboxLoss } from "../studio-sandbox-recovery";
import { STUDIO_PAUSE_ON_TIMEOUT } from "../studio-sandbox-lifetime";
import { runClaudeAgentLoop } from "@/lib/claude-sdk-runner";
import { claimStudioRuntimeAdmission, createSession, markSessionStateIfCurrent, updateSessionRuntime } from "@/lib/e2b-sessions";
import { isTurnCancellationRequested } from "@/lib/session-events";
import { StudioAgentRuntimeError } from "@/lib/studio-agent-runtime";
import { ensureFreshStudioScaffold } from "./fresh-dev-starter";
import { ensureFreshStudioDatabaseBootstrap } from "@/lib/studio-db-bootstrap";
import { isReadOnlyStudioInstruction } from "@/lib/studio-instruction-mode";
import { Sandbox } from "e2b";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import { verifyStudioPreviewReadiness, type StudioPreviewReadiness } from "../studio-preview-readiness";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { buildImplCompletionSummary, PREVIEW_DEV_COMMAND, resolveTurnReconnectRestoreRef } from "../studio-turn-support";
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
    result.summary ??= "This run was stopped. The full activity history and saved work are preserved.";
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
        message: "Build stopped.",
        cancelled: true,
      });
    }
  };
  const stopIfCancelled = async (candidate?: Sandbox): Promise<boolean> => {
    if (!(await isTurnCancellationRequested(runtimeSessionId, turnId))) return false;
    await emitCancelled(candidate);
    return true;
  };
  const createSandboxForTurn = async (): Promise<Sandbox | null> => {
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
    const creation = Sandbox.create(env.E2B_TEMPLATE_ID, {
      apiKey: env.E2B_API_KEY,
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
      ...(STUDIO_PAUSE_ON_TIMEOUT ? { lifecycle: { onTimeout: "pause" as const } } : {}),
      envs: {},
    });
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
      void creation.then((lateSandbox) => lateSandbox.kill().catch(() => {})).catch(() => {});
      await emitCancelled();
      return null;
    }
    await created.setTimeout(E2B_MAX_TIMEOUT_MS).catch((error) => {
      services.log.warn({ err: error, sandboxId: created.sandboxId }, "sandbox.setTimeout failed after create");
    });
    allocation.pending = true;
    if (await stopIfCancelled(created)) return null;
    return created;
  };

  if (!session) {
    emit.phase("creating-sandbox", "Starting sandbox (Harness + Claude Code preinstalled)...");
    const createdSandbox = await createSandboxForTurn();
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
    let reconnected = false;
    try {
      sandbox = await Sandbox.connect(session.sandboxId, {
        apiKey: env.E2B_API_KEY,
      });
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
      await markSessionStateIfCurrent(session.sessionId, "restoring", session.sandboxId).catch(() => false);
      emit.phase("restoring", "Sandbox was reaped. Rebuilding from snapshot...");
      const reconnectRestoreRef = resolveTurnReconnectRestoreRef({
        restoreFromSid,
        originSid: session.originSid,
        buildSessionId,
      });
      if (!reconnectRestoreRef) {
        result.error = "Sandbox was reaped and no durable source snapshot is available. Refusing to continue from a blank template.";
        await markSessionStateIfCurrent(session.sessionId, "expired", session.sandboxId).catch(() => false);
        return;
      }
      const rebuilt = await services.snapshots.rebuildTurnSandboxFromDurableSource({
        createSandbox: createSandboxForTurn,
        session,
        restoreRef: reconnectRestoreRef,
        userId,
        isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
      });
      if ("cancelled" in rebuilt) return;
      if ("failed" in rebuilt) {
        result.error = `Source snapshot restore failed: ${rebuilt.failed}. Refusing to continue from a blank template.`;
        await markSessionStateIfCurrent(session.sessionId, "expired", session.sandboxId).catch(() => false);
        return;
      }
      sandbox = rebuilt.sandbox;
      allocation.pending = false;
      bindStudioSandboxLifetime(sandbox);
      await markSessionStateIfCurrent(session.sessionId, "active", session.sandboxId).catch(() => false);
      if (rebuilt.agentId) {
        send({ type: "agent_persisted", agentId: rebuilt.agentId });
      }
      emit.phase("session-ready", "Continuing the conversation...", {
        sessionId: session.sessionId,
        previewUrl: session.previewUrl,
        turn: session.turnCount,
      });
      emit.phase("restored", "Source restored. Continuing with your message...", {
        sessionId: session.sessionId,
        previewUrl: session.previewUrl,
        appName: rebuilt.appName,
        appDescription: rebuilt.appDescription,
      });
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
        result.summary = "This read-only inspection was stopped. The full activity history is preserved.";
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
  return { ...ctx, session, allocation, emitCancelled, createSandboxForTurn, workspace };
}
export type OpenTurnWorkspaceResult = NonNullable<Awaited<ReturnType<typeof openTurnWorkspace>>>;
