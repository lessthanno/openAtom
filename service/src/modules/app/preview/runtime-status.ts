import { fillPreviewCover } from "./fill-project-cover";
import type { AuthUser } from "@/common/guards/auth.guard";
import { loadAppRuntimeEnv, rewriteFlyDevUrl } from "@/lib/app-runtime";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { acquireStudioRuntimeLease, studioRuntimeLeaseKey } from "../studio-runtime-lease";
import { getTurnStatusEnvelope } from "@/lib/session-events";
import { NotFoundException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { verifyStudioPreviewReadiness, type StudioPreviewReadiness } from "../studio-preview-readiness";
import { shouldRejectStudioDefaultScaffold, studioPreviewRestoreHint } from "../studio-preview-status";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { isStudioSandboxLifecycleError } from "../studio-sandbox-recovery";
import { type PreviewResources } from "./resources";

export async function status(resources: PreviewResources, id: string, opts: { user?: AuthUser; editorPreview?: boolean } = {}) {
  const runtime = await resources.refs.resolveRuntimeSessionRef(id, opts.user);
  const session = runtime.session;
  if (!session) {
    // The first build turn is created durably before E2B allocation has
    // attached a SessionRecord. During that normal window, status polling
    // must follow the active SSE turn instead of misclassifying the app as
    // an expired build with no source snapshot.
    const pendingTurn = await getTurnStatusEnvelope(runtime.sessionId);
    if (pendingTurn.activeTurn) {
      const now = Date.now();
      return {
        sessionId: runtime.sessionId,
        sandboxId: null,
        previewUrl: null,
        workDir: "/home/user/app",
        turnCount: 0,
        createdAt: now,
        lastActiveAt: now,
        flyAppName: null,
        deployedUrl: null,
        ...pendingTurn,
        state: "starting-preview",
      };
    }
    const restorableSnapshotId = await resources.refs.findRestorableSnapshotId({
      requestedRef: id.trim(),
      buildSessionId: runtime.buildSessionId,
    });
    const recoverable = Boolean(restorableSnapshotId);
    throw new NotFoundException({
      code: "APP_RUNTIME_NOT_FOUND",
      message: "No active runtime was found for this app. It may have expired or been closed.",
      details: {
        state: "expired",
        ...studioPreviewRestoreHint(recoverable),
      },
    });
  }
  const configuredPublicDomain =
    resources.configService.get<string>("FLY_PUBLIC_APPS_DOMAIN") ?? resources.configService.get<string>("ATOMS_DOMAIN_ROOT") ?? undefined;
  const deployedUrl = rewriteFlyDevUrl(session.deployedUrl ?? null, session.flyAppName ?? null, configuredPublicDomain);
  const staleRuntimeStatus = async (error: string) => ({
    sessionId: session.sessionId,
    sandboxId: session.sandboxId,
    previewUrl: session.previewUrl,
    workDir: session.workDir,
    turnCount: session.turnCount,
    createdAt: session.createdAt,
    lastActiveAt: session.lastActiveAt,
    flyAppName: session.flyAppName ?? null,
    deployedUrl,
    ...(await getTurnStatusEnvelope(session.sessionId)),
    state: "stale" as const,
    error,
    ...studioPreviewRestoreHint(
      Boolean(
        await resources.refs.findRestorableSnapshotId({
          requestedRef: id.trim(),
          buildSessionId: runtime.buildSessionId,
        })
      )
    ),
  });
  const buildSessionHasPersistedBuild =
    session.turnCount > 0 || !runtime.buildSessionId
      ? false
      : Boolean(
          await resources.prisma.buildSession
            .findFirst({
              where: { id: runtime.buildSessionId },
              select: {
                builtAgentId: true,
                appSnapshots: {
                  select: { id: true },
                  orderBy: { createdAt: "desc" },
                  take: 1,
                },
              },
            })
            .then((row) => row?.builtAgentId || row?.appSnapshots[0]?.id)
            .catch(() => null)
        );
  const turnEnvelope = await getTurnStatusEnvelope(session.sessionId);
  // Do not restart a sandbox while restore owns its port and database.
  if (session.state === "restoring") {
    const ownerId = opts.user?.id ?? session.userId;
    if (ownerId && !turnEnvelope.activeTurn) {
      const key = studioRuntimeLeaseKey(ownerId, runtime.buildSessionId ?? id.trim());
      if ((await getRuntimeRedis().exists(key)) === 0) return staleRuntimeStatus("Preview restore lease expired");
    }
    return {
      sessionId: session.sessionId,
      sandboxId: session.sandboxId,
      previewUrl: null,
      workDir: session.workDir,
      turnCount: session.turnCount,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      flyAppName: session.flyAppName ?? null,
      deployedUrl,
      ...turnEnvelope,
      state: "starting-preview",
    };
  }
  const shouldRejectDefaultScaffold = shouldRejectStudioDefaultScaffold({
    activeTurn: turnEnvelope.activeTurn === true,
    turnCount: session.turnCount,
    hasPersistedBuild: buildSessionHasPersistedBuild,
  });

  let sandbox: Sandbox | null = null;
  try {
    const env = loadAppRuntimeEnv(resources.configService);
    sandbox = await Sandbox.connect(session.sandboxId, { apiKey: env.E2B_API_KEY });
  } catch {
    return staleRuntimeStatus("Sandbox is not reachable");
  }
  await Promise.resolve(sandbox.setTimeout?.(E2B_MAX_TIMEOUT_MS)).catch(() => undefined);

  const previewPausedForDeploy = await resources.runtime.restorePreviewIfDeployIdle(session, sandbox);
  if (previewPausedForDeploy) {
    return {
      sessionId: session.sessionId,
      sandboxId: session.sandboxId,
      previewUrl: session.previewUrl,
      workDir: session.workDir,
      turnCount: session.turnCount,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      flyAppName: session.flyAppName ?? null,
      deployedUrl,
      ...(await getTurnStatusEnvelope(session.sessionId)),
      state: "deploying",
      error: "Publish is running; preview is paused during production build.",
    };
  }

  let previewReadiness: StudioPreviewReadiness;
  try {
    previewReadiness = await verifyStudioPreviewReadiness(sandbox, {
      // A starter page is normal during generation, but is never a user preview.
      // Classify it first; only a completed build needs snapshot recovery.
      waitForFirstApi: turnEnvelope.activeTurn === true && session.turnCount === 0 && !buildSessionHasPersistedBuild && !session.originSid,
      rejectDefaultScaffold: true,
    });
  } catch (error) {
    if (isStudioSandboxLifecycleError(error)) {
      return staleRuntimeStatus("Sandbox is not reachable");
    }
    throw error;
  }
  const restartPreview = async (reason: string) => {
    // Status polling may hit multiple workers while the first cold start compiles.
    try {
      const lease = await acquireStudioRuntimeLease(getRuntimeRedis(), `atoms:preview-restart:${session.sandboxId}`, {
        ttlMs: 120_000,
      });
      if (!lease) return;
      try {
        await resources.runtime.restartPreviewServerAfterPublishBuild(sandbox, session.sessionId, session.workDir ?? "/home/user/app");
      } finally {
        await lease.release();
      }
    } catch (error) {
      resources.log.warn(
        {
          sid: session.sessionId,
          reason,
          err: error instanceof Error ? error.message : String(error),
        },
        "failed to restart preview server"
      );
    }
  };

  if (previewReadiness.status === "port-closed") {
    // Cold start: sandbox is alive but the preview server stopped (e.g. after auto-pause).
    // Kick off dev server in background and let the client poll until port opens.
    void restartPreview("closed-port");
    return {
      sessionId: session.sessionId,
      sandboxId: session.sandboxId,
      previewUrl: session.previewUrl,
      workDir: session.workDir,
      turnCount: session.turnCount,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      flyAppName: session.flyAppName ?? null,
      deployedUrl,
      ...(await getTurnStatusEnvelope(session.sessionId)),
      state: "starting-preview",
      error: "Dev server restarting",
    };
  }

  if (previewReadiness.status === "corrupt-preview-runtime") {
    void restartPreview("corrupt-preview-runtime");
    return {
      sessionId: session.sessionId,
      sandboxId: session.sandboxId,
      previewUrl: session.previewUrl,
      workDir: session.workDir,
      turnCount: session.turnCount,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      flyAppName: session.flyAppName ?? null,
      deployedUrl,
      ...(await getTurnStatusEnvelope(session.sessionId)),
      state: "starting-preview",
      error: "Preview runtime build cache was stale; restarting dev server",
    };
  }

  if (previewReadiness.status === "http-error") {
    return {
      sessionId: session.sessionId,
      sandboxId: session.sandboxId,
      previewUrl: session.previewUrl,
      workDir: session.workDir,
      turnCount: session.turnCount,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      flyAppName: session.flyAppName ?? null,
      deployedUrl,
      ...(await getTurnStatusEnvelope(session.sessionId)),
      state: "starting-preview",
      error: previewReadiness.httpStatus ? `Preview returned HTTP ${previewReadiness.httpStatus}` : "Preview did not return a valid HTTP response",
    };
  }

  if (previewReadiness.status === "starting-preview") {
    return {
      sessionId: session.sessionId,
      sandboxId: session.sandboxId,
      previewUrl: session.previewUrl,
      workDir: session.workDir,
      turnCount: session.turnCount,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      flyAppName: session.flyAppName ?? null,
      deployedUrl,
      ...(await getTurnStatusEnvelope(session.sessionId)),
      state: "starting-preview",
      error: "Starting preview",
    };
  }

  // Port can be open while workspace silently fell back to the scaffold
  // template (e.g. sandbox reset/recreated without snapshot restore).
  if (previewReadiness.status === "default-scaffold") {
    if (!shouldRejectDefaultScaffold && turnEnvelope.activeTurn === true) {
      return {
        sessionId: session.sessionId,
        sandboxId: session.sandboxId,
        previewUrl: null,
        workDir: session.workDir,
        turnCount: session.turnCount,
        createdAt: session.createdAt,
        lastActiveAt: session.lastActiveAt,
        flyAppName: session.flyAppName ?? null,
        deployedUrl,
        ...(await getTurnStatusEnvelope(session.sessionId)),
        state: "building",
      };
    }
    return staleRuntimeStatus("Sandbox serves default scaffold; snapshot restore required");
  }

  const latest = await getTurnStatusEnvelope(session.sessionId);
  if (opts.editorPreview && opts.user && runtime.buildSessionId && !latest.activeTurn && previewReadiness.status === "ready") {
    // Upgrade the running Vite proxy once on a normal editor visit. No new VM.
    const needsBridge = await sandbox.commands.run(
      "test -f /home/user/app/frontend/vite.config.ts && test ! -f /home/user/.atoms/data-runtime.mjs && echo upgrade || true",
      { timeoutMs: 3000 }
    ).then(r => r.stdout.trim() === "upgrade").catch(() => false);
    if (needsBridge) {
      const lease = await acquireStudioRuntimeLease(getRuntimeRedis(), studioRuntimeLeaseKey(opts.user.id, runtime.buildSessionId), { ttlMs: 120000 });
      if (lease) {
        try {
          await resources.runtime.restartPreviewServerAfterPublishBuild(sandbox, session.sessionId, session.workDir);
        } finally {
          await lease.release();
        }
      }
    }
    void fillPreviewCover(resources, sandbox, opts.user.id, runtime.buildSessionId, session.sessionId, session.previewUrl);
  }
  return {
    sessionId: session.sessionId,
    sandboxId: session.sandboxId,
    previewUrl: session.previewUrl,
    workDir: session.workDir,
    turnCount: session.turnCount,
    createdAt: session.createdAt,
    lastActiveAt: session.lastActiveAt,
    flyAppName: session.flyAppName ?? null,
    deployedUrl,
    ...latest,
    state: "active",
  };
}
