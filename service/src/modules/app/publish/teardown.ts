import type { AuthUser } from "@/common/guards/auth.guard";
import { loadAppRuntimeEnv } from "@/lib/app-runtime";
import { markSessionStateIfCurrent } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { NotFoundException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { type StudioPublishResources } from "./resources";
import { recordDeployFrame } from "./deploy-state";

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
  await resources.prisma.agent.update({
    where: { id: agent.id },
    data: {
      status: "DRAFT",
      deployedUrl: null,
      flyAppName: null,
      publishedAt: null,
    },
  });
  if (buildSessionId) {
    await resources.prisma.buildSession
      .update({
        where: { id: buildSessionId },
        data: { builtAgentUrl: null },
      })
      .catch(() => {});
  }
  const runtimeSessionIds = [session?.sessionId, buildSession?.runtimeSessionId, agent.sid].filter((value): value is string => Boolean(value));
  await Promise.all(
    [...new Set(runtimeSessionIds)].map((sessionId) =>
      getRuntimeRedis()
        .hdel(`atoms:e2b:session:${sessionId}`, "flyAppName", "deployedUrl")
        .catch(() => {})
    )
  );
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
