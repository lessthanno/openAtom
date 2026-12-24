import type { AuthUser } from "@/common/guards/auth.guard";
import { loadAppRuntimeEnv } from "@/lib/app-runtime";
import { markSessionStateIfCurrent } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { BadGatewayException, NotFoundException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { type StudioPublishResources } from "./resources";
import { recordDeployFrame, deployLookupIds, deploySeqKey, deployStateKey, deployStreamKey } from "./deploy-state";

export async function cancelDeploy(resources: StudioPublishResources, id: string, opts: { user?: AuthUser } = {}) {
  const runtime = await resources.refs.resolveRuntimeSessionRef(id, opts.user);
  const session = runtime.session;
  if (!session) {
    await getRuntimeRedis()
      .del(resources.runtime.deployLockKey(id), resources.runtime.deployPreviewPausedKey(id))
      .catch(() => {});
    throw new NotFoundException({
      sessionId: runtime.sessionId,
      state: "expired",
      error: "Session does not exist or has expired",
    });
  }

  resources.activeDeploys.get(session.sessionId)?.abort();
  const env = loadAppRuntimeEnv(resources.configService);
  const sandbox = await Sandbox.connect(session.sandboxId, { apiKey: env.E2B_API_KEY });
  await sandbox.commands.run("bash -lc '" + 'pkill -f "[n]ext build" 2>/dev/null || true; ' + 'pkill -f "[n]pm run build" 2>/dev/null || true; ' + "'", {
    cwd: session.workDir,
    timeoutMs: 10_000,
    requestTimeoutMs: 15_000,
  });
  await resources.runtime.restartPreviewServerAfterPublishBuild(sandbox, session.sessionId, session.workDir);
  await markSessionStateIfCurrent(session.sessionId, "active", session.sandboxId).catch(() => false);
  await getRuntimeRedis()
    .del(resources.runtime.deployLockKey(id), resources.runtime.deployLockKey(session.sessionId))
    .catch(() => {});
  const cancelFrame = {
    phase: "cancelled",
    message: "Publish cancelled",
    cancelled: true,
  };
  await recordDeployFrame(resources, runtime.requestedRef, cancelFrame).catch(() => {});
  if (runtime.requestedRef !== session.sessionId) {
    await recordDeployFrame(resources, session.sessionId, cancelFrame).catch(() => {});
  }
  return { ok: true, sessionId: session.sessionId, previewUrl: session.previewUrl };
}

export async function unpublish(resources: StudioPublishResources, id: string, opts: { user?: AuthUser } = {}) {
  const { agent, buildSessionId, buildSession, session } = await resources.refs.resolveOwnedAppRef(id, opts.user);
  if (!agent) {
    throw new NotFoundException({ code: "NOT_FOUND", message: "App not found" });
  }
  const teardown = agent.flyAppName ? await destroyFlyApp(resources, agent.flyAppName) : { ok: true, skipped: true as const };
  if (!teardown.ok) {
    throw new BadGatewayException("Could not confirm the app was removed. Try unpublishing again.");
  }
  const projectId = agent.buildSessionId ?? buildSessionId;
  await resources.prisma.$transaction(async tx => {
    await tx.agent.update({
      where: { id: agent.id, creatorId: agent.creatorId, publishedAt: agent.publishedAt, flyAppName: agent.flyAppName },
      data: { status: "DRAFT", deployedUrl: null, flyAppName: null, publishedAt: null },
    });
    if (projectId) {
      await tx.buildSession.update({
        where: { id: projectId, userId: agent.creatorId },
        data: { builtAgentUrl: null },
      });
    } else {
      await tx.buildSession.updateMany({
        where: { builtAgentId: agent.id, userId: agent.creatorId },
        data: { builtAgentUrl: null },
      });
    }
  });
  // Invalidate both editor and runtime aliases, without deleting publish locks.
  const ids = new Set([...deployLookupIds(resources, id, { buildSession, session, agent }), projectId]);
  const redis = getRuntimeRedis();
  const batch = redis.multi();
  for (const key of ids) {
    if (!key) continue;
    batch.del(deployStateKey(resources, key), deployStreamKey(resources, key), deploySeqKey(resources, key));
    batch.hdel("atoms:e2b:session:" + key, "flyAppName", "deployedUrl");
  }
  await batch.exec();
  return {
    ok: true,
    agent: {
      id: agent.id,
      status: "DRAFT",
      deployedUrl: null,
    },
    teardown,
  };
}

export async function destroyFlyApp(
  resources: StudioPublishResources,
  flyAppName: string
): Promise<{ ok: boolean; skipped?: boolean; status?: number; error?: string }> {
  const token = resources.configService.get<string>("FLY_API_TOKEN") ?? process.env.FLY_API_TOKEN;
  if (!token) {
    resources.log.warn({ flyAppName }, "FLY_API_TOKEN unset — skipping fly app teardown on app unpublish");
    return { ok: false, skipped: true, error: "FLY_API_TOKEN unset" };
  }
  try {
    const res = await fetch(`https://api.machines.dev/v1/apps/${encodeURIComponent(flyAppName)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok || res.status === 404) {
      return { ok: true, status: res.status };
    }
    const body = await res.text().catch(() => "");
    resources.log.warn({ flyAppName, status: res.status, body: body.slice(0, 200) }, "fly app destroy returned non-OK on app unpublish");
    return { ok: false, status: res.status, error: body.slice(0, 500) || res.statusText };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    resources.log.warn({ flyAppName, err: msg }, "fly app destroy threw on app unpublish");
    return { ok: false, error: msg };
  }
}
