import { readPreviewData } from "./data-store";
import { lockPreviewData } from "./data-sync";
import { localStage } from "../local-stage";
import { fillPreviewCover } from "./fill-project-cover";
import { confirmSandboxLoss, isConfirmedSandboxLoss } from "../studio-sandbox-recovery";
import { STUDIO_PAUSE_ON_TIMEOUT } from "../studio-sandbox-lifetime";
import type { AuthUser } from "@/common/guards/auth.guard";
import { AppRuntimeError, loadAppRuntimeEnv, type AppRuntimeEnv } from "@/lib/app-runtime";
import { claimStudioRuntimeAdmission, createSession, markSessionStateIfCurrent, updateSessionRuntime } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { HttpException, HttpStatus, InternalServerErrorException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { randomBytes, randomUUID } from "node:crypto";
import { verifyStudioPreviewReadiness } from "../studio-preview-readiness";
import { shouldRejectStudioDefaultScaffold } from "../studio-preview-status";
import { acquireStudioRuntimeLease, studioRuntimeLeaseKey, StudioRuntimeLeaseLostError } from "../studio-runtime-lease";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { type PreviewResources } from "./resources";

export async function restoreRuntime(
  resources: PreviewResources,
  id: string,
  _body: { restoreFromSid?: string },
  opts: { user: AuthUser; onPhase?: (phase: string) => void }
): Promise<{
  sessionId: string;
  sandboxId: string;
  previewUrl: string;
  state: "active";
  restoredFromSnapshot: boolean;
  sourceOnly?: boolean;
}> {
  let env: AppRuntimeEnv;
  try {
    env = loadAppRuntimeEnv(resources.configService);
  } catch (error) {
    if (error instanceof AppRuntimeError) {
      throw new HttpException(
        {
          code: "APP_RUNTIME",
          message: error.message,
        },
        error.status
      );
    }
    throw error;
  }
  const runtime = await resources.refs.resolveRuntimeSessionRef(id, opts.user);
  opts.onPhase?.("checking-source");
  const restoreRef = runtime.buildSessionId || id.trim();
  const originSid = restoreRef;
  const restorableSnapshotId = await resources.refs.findRestorableSnapshotId({
    requestedRef: restoreRef,
    buildSessionId: runtime.buildSessionId,
  });
  if (!restorableSnapshotId) {
    throw new HttpException(
      {
        code: "PREVIEW_SNAPSHOT_NOT_FOUND",
        message: "No saved source is available for this completed build.",
        details: {
          recoverable: false,
          nextAction: "REBUILD_FROM_CONVERSATION",
          guidance: "Rebuild from the saved conversation to create a recoverable source snapshot.",
        },
      },
      HttpStatus.CONFLICT
    );
  }
  const runtimeSessionId = runtime.session?.sessionId ?? `s_${randomBytes(8).toString("hex")}`;
  const lockKey = studioRuntimeLeaseKey(opts.user.id, runtime.buildSessionId ?? id.trim());
  const restoreLease = await acquireStudioRuntimeLease(getRuntimeRedis(), lockKey, {
    ttlMs: 120_000,
    renewIntervalMs: 40_000,
    tokenFactory: () => `preview:${randomUUID()}`,
  });
  if (!restoreLease) {
    throw new HttpException(
      {
        code: "PREVIEW_RESTORE_IN_PROGRESS",
        message: "The preview sandbox is already being restored.",
      },
      HttpStatus.CONFLICT
    );
  }
  if (runtime.session) {
    const generation = await claimStudioRuntimeAdmission(
      runtime.session.sessionId,
      { ownerKind: "preview", ownerId: `preview:${restoreRef}`, generation: (runtime.session.generation ?? 0) + 1 },
      runtime.session.sandboxId
    );
    if (generation != null) {
      runtime.session.generation = generation;
      runtime.session.ownerKind = "preview";
      runtime.session.ownerId = `preview:${restoreRef}`;
    }
  }
  const assertRestoreLeaseCurrent = async () => {
    if (!(await restoreLease.isCurrent())) throw new StudioRuntimeLeaseLostError();
  };

  let session = runtime.session;
  let sandbox: Sandbox | null = null;
  let createdSandbox = false;
  let dataLease: Awaited<ReturnType<typeof lockPreviewData>> = null;
  try {
    if (session) {
      const priorState = session.state;
      let markedRestoring = false;
      try {
        opts.onPhase?.("connecting-sandbox");
        sandbox = await Sandbox.connect(session.sandboxId, { apiKey: env.E2B_API_KEY });
        await sandbox.setTimeout(E2B_MAX_TIMEOUT_MS).catch((error) => {
          resources.log.warn({ err: error, sandboxId: sandbox?.sandboxId }, "sandbox.setTimeout failed after preview restore connect");
        });
        const previewReadiness = await verifyStudioPreviewReadiness(sandbox, {
          rejectDefaultScaffold: shouldRejectStudioDefaultScaffold({
            activeTurn: false,
            turnCount: session.turnCount,
            hasPersistedBuild: Boolean(restorableSnapshotId),
          }),
          portAttempts: 1,
        });
        const requiresSource = previewReadiness.status === "default-scaffold";
        if (requiresSource) {
          markedRestoring = await markSessionStateIfCurrent(session.sessionId, "restoring", session.sandboxId);
          const restored = await resources.snapshots.restoreSandboxFromSid(sandbox, restoreRef, session, opts.user.id, opts.onPhase);
          if (!restored.restored) {
            throw new AppRuntimeError(`Source snapshot restore failed: ${restored.reason ?? "unknown"}.`, 500);
          }
        } else if (previewReadiness.status !== "ready") {
          opts.onPhase?.("starting-preview");
          markedRestoring = await markSessionStateIfCurrent(session.sessionId, "restoring", session.sandboxId);
          await resources.runtime.restartPreviewServerAfterPublishBuild(sandbox, session.sessionId, session.workDir);
        }

        const previewUrl = `https://${sandbox.getHost(3000)}`;
        await assertRestoreLeaseCurrent();
        session.previewUrl = previewUrl;
        session.state = "active";
        const runtimeUpdated = await updateSessionRuntime(session.sessionId, session.sandboxId, {
          sandboxId: session.sandboxId,
          previewUrl,
          workDir: session.workDir,
          state: "active",
        });
        if (!runtimeUpdated) throw new StudioRuntimeLeaseLostError();
        if (runtime.buildSessionId) {
          void fillPreviewCover(resources, sandbox, opts.user.id, runtime.buildSessionId, session.sessionId, previewUrl);
        }
        return {
          sessionId: session.sessionId,
          sandboxId: session.sandboxId,
          previewUrl,
          state: "active",
          restoredFromSnapshot: requiresSource,
        };
      } catch (error) {
        if (error instanceof StudioRuntimeLeaseLostError) throw error;
        // A failed in-place restore must not strand a healthy prior runtime
        // in "restoring" or overwrite a newer build's runtime admission.
        if (markedRestoring && (await restoreLease.isCurrent().catch(() => false))) {
          await markSessionStateIfCurrent(session.sessionId, priorState, session.sandboxId).catch(() => false);
        }
        if (sandbox || error instanceof AppRuntimeError || !isConfirmedSandboxLoss(error)) throw error;
        const previousId = session.sandboxId;
        if (!(await confirmSandboxLoss(() => Sandbox.getInfo(previousId, {
          apiKey: env.E2B_API_KEY, requestTimeoutMs: 10_000,
        })))) throw error;
        sandbox = null;
      }
    }

    let backup: Buffer | null = null;
    if (runtime.buildSessionId) {
      dataLease = await lockPreviewData(runtime.buildSessionId);
      if (!dataLease) throw new HttpException("Preview sync busy.", 409);
      backup = await readPreviewData(resources.prisma, runtime.buildSessionId, opts.user.id);
    }
    opts.onPhase?.("creating-sandbox");
    sandbox = await Sandbox.create(env.E2B_TEMPLATE_ID, {
      apiKey: env.E2B_API_KEY,
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
      ...(STUDIO_PAUSE_ON_TIMEOUT ? { lifecycle: { onTimeout: "pause" as const } } : {}),
      envs: {},
    });
    createdSandbox = true;
    await sandbox.setTimeout(E2B_MAX_TIMEOUT_MS).catch((error) => {
      resources.log.warn({ err: error, sandboxId: sandbox?.sandboxId }, "sandbox.setTimeout failed after preview restore create");
    });
    const workDir = "/home/user/app";
    const previewUrl = `https://${sandbox.getHost(3000)}`;

    await assertRestoreLeaseCurrent();
    if (session) {
      const replacedLifecycleId = session.sandboxId;
      Object.assign(session, {
        sandboxId: sandbox.sandboxId,
        previewUrl,
        workDir,
        state: "restoring" as const,
      });
      const runtimeUpdated = await updateSessionRuntime(session.sessionId, replacedLifecycleId, {
        sandboxId: sandbox.sandboxId,
        previewUrl,
        workDir,
        state: "restoring",
        originSid,
      });
      if (!runtimeUpdated) throw new StudioRuntimeLeaseLostError();
    } else {
      session = await createSession({
        sessionId: runtimeSessionId,
        sandboxId: sandbox.sandboxId,
        previewUrl,
        workDir,
        userId: opts.user.id,
        ...(runtime.buildSessionId ? { buildSessionId: runtime.buildSessionId } : {}),
        originSid,
        state: "restoring",
      });
    }

    const restoreStarted = performance.now();
    const restored = await resources.snapshots.restoreSandboxFromSid(sandbox, restoreRef, session, opts.user.id, opts.onPhase, backup ?? undefined);
    if (dataLease && !await dataLease.isCurrent()) throw new StudioRuntimeLeaseLostError();
    if (!restored.restored) {
      throw new AppRuntimeError(`Source snapshot restore failed: ${restored.reason ?? "unknown"}.`, 500);
    }

    await assertRestoreLeaseCurrent();
    session.state = "active";
    session.originSid = originSid;
    const runtimeUpdated = await updateSessionRuntime(session.sessionId, session.sandboxId, {
      sandboxId: sandbox.sandboxId,
      previewUrl,
      workDir,
      state: "active",
      originSid,
    });
    if (!runtimeUpdated) throw new StudioRuntimeLeaseLostError();
    if (runtime.buildSessionId) {
      await resources.prisma.buildSession.update({
        where: { id: runtime.buildSessionId },
        data: { runtimeSessionId: session.sessionId },
      });
    }
    resources.log.info(
      {
        buildSessionId: runtime.buildSessionId,
        runtimeSessionId: session.sessionId,
        sandboxId: sandbox.sandboxId,
      },
      "studio preview runtime restored without creating an agent turn"
    );
    if (runtime.buildSessionId) {
      void localStage(runtime.buildSessionId, backup ? "preview-data-restored" : "preview-source-only", Math.round(performance.now() - restoreStarted));
      void fillPreviewCover(resources, sandbox, opts.user.id, runtime.buildSessionId, session.sessionId, previewUrl);
    }
    return {
      sessionId: session.sessionId,
      sandboxId: sandbox.sandboxId,
      previewUrl,
      state: "active",
      restoredFromSnapshot: true,
      sourceOnly: !backup,
    };
  } catch (error) {
    if (error instanceof StudioRuntimeLeaseLostError) {
      if (createdSandbox && sandbox) await sandbox.kill().catch(() => {});
      throw new HttpException(
        {
          code: "PREVIEW_RESTORE_SUPERSEDED",
          message: "A newer preview restore replaced this request.",
        },
        HttpStatus.CONFLICT
      );
    }
    if (session && createdSandbox) await markSessionStateIfCurrent(session.sessionId, "expired", session.sandboxId).catch(() => false);
    if (createdSandbox && sandbox) await sandbox.kill().catch(() => {});
    if (error instanceof HttpException) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    resources.log.error(
      {
        err: detail,
        buildSessionId: runtime.buildSessionId,
        runtimeSessionId,
      },
      "studio preview runtime restore failed"
    );
    throw new InternalServerErrorException({
      code: "PREVIEW_RESTORE_FAILED",
      message: "The preview sandbox could not be restored.",
      details: { guidance: "Retry the preview. Your completed conversation is unchanged." },
    });
  } finally {
    await dataLease?.release().catch(() => false);
    await restoreLease.release().catch(() => false);
  }
}
