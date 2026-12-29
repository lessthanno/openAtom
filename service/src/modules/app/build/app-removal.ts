import { assertProjectDeletionAllowed } from "@/common/project-deletion";
import type { AuthUser } from "@/common/guards/auth.guard";
import { AppRuntimeError, loadAppRuntimeEnv } from "@/lib/app-runtime";
import { deleteSession, getSession, markSessionStateIfCurrent } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { getActiveTurn, requestTurnCancellation } from "@/lib/session-events";
import { BadRequestException, HttpException, NotFoundException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { type AppBuildResources } from "./resources";

export async function close(resources: AppBuildResources, id: string, opts: { user?: AuthUser } = {}) {
  let env;
  try {
    env = loadAppRuntimeEnv(resources.configService);
  } catch (err) {
    if (err instanceof AppRuntimeError) {
      throw new HttpException({ code: "APP_RUNTIME", message: err.message }, err.status);
    }
    throw err;
  }
  const runtime = await resources.refs.resolveRuntimeSessionRef(id, opts.user);
  const session = runtime.session;
  if (!session) return { ok: true, killed: false };

  // Refuse to kill while a build turn is running. Frontend fires `/close`
  // from React cleanup on unmount/refresh, which collides with an ongoing
  // restore: `sandbox.kill()` makes commands inside `runBuildTurnTask`
  // raise `2: [unknown] terminated`, which surfaces on the new SSE
  // stream the refreshed page subscribes to. Let TTL or the next
  // explicit close (after the turn completes) handle cleanup.
  if (await getActiveTurn(session.sessionId)) {
    return { ok: true, killed: false, reason: "active turn" };
  }
  if (
    (await getRuntimeRedis().exists(resources.runtime.deployLockKey(runtime.requestedRef))) ||
    (await getRuntimeRedis().exists(resources.runtime.deployLockKey(session.sessionId)))
  ) {
    return { ok: true, killed: false, reason: "deploy in progress" };
  }

  let killed = false;
  try {
    const sandbox = await Sandbox.connect(session.sandboxId, {
      apiKey: env.E2B_API_KEY,
    });
    killed = (await sandbox.kill()) === true;
  } catch (err) {
    resources.log.warn(`[app/close] sandbox ${session.sandboxId} kill failed (likely already gone): ${err instanceof Error ? err.message : String(err)}`);
  }
  const runtimeSessionId = session.sessionId;
  const expectedLifecycleId = session.sandboxId;
  const stillCurrent = await markSessionStateIfCurrent(runtimeSessionId, "closing", expectedLifecycleId).catch(() => false);
  if (!stillCurrent) {
    return {
      ok: true,
      killed,
      sessionId: runtimeSessionId,
      buildSessionId: runtime.buildSessionId,
      requestedRef: runtime.requestedRef,
      reason: "runtime superseded",
    };
  }
  await deleteSession(runtimeSessionId, {
    expectedLifecycleId,
    terminalizeEvents: true,
    code: "RUNTIME_CLOSED",
    reason: "Runtime session closed.",
    restorable: true,
  });
  return {
    ok: true,
    killed,
    sessionId: runtimeSessionId,
    buildSessionId: runtime.buildSessionId,
    requestedRef: runtime.requestedRef,
  };
}

export async function killRuntimeForAppDelete(
  resources: AppBuildResources,
  sessionId: string,
  user: AuthUser,
  buildSessionId: string | null
): Promise<{
  sessionId: string;
  killed: boolean;
  skipped?: boolean;
  error?: string;
}> {
  const session = await getSession(sessionId);
  await resources.refs.assertRuntimeOwner(user, sessionId, session);
  if (session?.buildSessionId && session.buildSessionId !== buildSessionId) resources.refs.runtimeForbidden();
  // Planning can hold a build slot before the sandbox session exists.
  // Signal only this turn. The producer releases its own lease in finally.
  const active = await getActiveTurn(sessionId);
  if (active) await requestTurnCancellation(sessionId, active.turnId);
  if (!session) return { sessionId, killed: false, skipped: true };

  const expectedLifecycleId = session.sandboxId;
  const claimed = await markSessionStateIfCurrent(session.sessionId, "closing", expectedLifecycleId).catch(() => false);
  if (!claimed) return { sessionId, killed: false, skipped: true };

  let killed = false;
  let error: string | undefined;
  try {
    const env = loadAppRuntimeEnv(resources.configService);
    const sandbox = await Sandbox.connect(session.sandboxId, {
      apiKey: env.E2B_API_KEY,
    });
    killed = (await sandbox.kill()) === true;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    resources.log.warn({ err, sessionId, sandboxId: session.sandboxId }, "sandbox kill failed during app delete");
  }

  await deleteSession(session.sessionId, {
    expectedLifecycleId,
    terminalizeEvents: true,
    code: "RUNTIME_CLOSED",
    reason: "App deleted.",
    restorable: false,
  }).catch(() => {});

  return { sessionId, killed, ...(error ? { error } : {}) };
}

export async function deleteApp(resources: AppBuildResources, id: string, opts: { user?: AuthUser } = {}) {
  const user = opts.user;
  if (!user) return resources.refs.runtimeForbidden();
  assertProjectDeletionAllowed(user);
  const { agent, buildSessionId, session } = await resources.refs.resolveOwnedAppRef(id, user);
  if (!agent && !buildSessionId) {
    throw new NotFoundException({ code: "NOT_FOUND", message: "App session not found" });
  }
  if (!buildSessionId && !agent?.sid) {
    throw new BadRequestException({
      code: "APP_SESSION_REQUIRED",
      message: "This legacy app has no Studio session id and cannot be deleted from the Apps session flow.",
    });
  }

  const buildSession = buildSessionId
    ? await resources.prisma.buildSession.findFirst({
        where: {
          id: buildSessionId,
          userId: user.id,
        },
        select: {
          id: true,
          runtimeSessionId: true,
          builtAgentId: true,
        },
      })
    : null;

  if (buildSessionId && (!buildSession || (agent && agent.buildSessionId !== buildSessionId))) {
    throw new BadRequestException("The published app does not match this project. Refresh before deleting.");
  }

  const runtimeIds = new Set<string>();
  if (session?.sessionId) runtimeIds.add(session.sessionId);
  if (buildSession?.runtimeSessionId) runtimeIds.add(buildSession.runtimeSessionId);
  const runtimeTeardowns = [];
  for (const runtimeId of runtimeIds) {
    runtimeTeardowns.push(await killRuntimeForAppDelete(resources, runtimeId, user, buildSessionId));
  }

  const flyTeardown = agent?.flyAppName ? await resources.publish.destroyFlyApp(agent.flyAppName) : { ok: true, skipped: true as const };

  const agentId = agent?.id ?? null;
  // Do not cascade to other demo cards with the same placeholder builtAgentId.
  const buildSessionOr: Array<Record<string, unknown>> = buildSessionId ? [{ id: buildSessionId }] : [];

  const snapshotOr: Array<Record<string, unknown>> = [];
  if (agentId) snapshotOr.push({ agentId, agent: { creatorId: user.id }, buildSessionId: null });
  if (buildSessionId) snapshotOr.push({ buildSessionId, buildSession: { userId: user.id } });

  let deleted = {
    agents: 0,
    buildSessions: 0,
    snapshots: 0,
    versions: 0,
    reviews: 0,
    installs: 0,
    likes: 0,
    executions: 0,
    chatMessages: 0,
    artifacts: 0,
    memories: 0,
    dailySessions: 0,
    tasks: 0,
    taskRuns: 0,
  };

  await resources.prisma.$transaction(
    async (tx) => {
      if (agentId) {
        const versions = await tx.agentVersion.deleteMany({ where: { agentId, agent: { creatorId: user.id } } });
        deleted = {
          ...deleted,
          versions: versions.count,
        };
      }

      if (snapshotOr.length > 0) {
        const snapshots = await tx.appSnapshot.deleteMany({ where: { OR: snapshotOr } });
        deleted.snapshots = snapshots.count;
      }

      if (agentId) {
        const agents = await tx.agent.deleteMany({ where: { id: agentId, creatorId: user.id } });
        deleted.agents = agents.count;
      }

      if (buildSessionOr.length > 0) {
        const buildSessions = await tx.buildSession.deleteMany({ where: { userId: user.id, OR: buildSessionOr } });
        deleted.buildSessions = buildSessions.count;
      }
    },
    {
      maxWait: 10_000,
      timeout: 60_000,
    }
  );

  await resources.publish.clearDeployRuntimeKeys([id, buildSessionId, buildSession?.runtimeSessionId, session?.sessionId, agent?.sid]);

  return {
    ok: true,
    deleted,
    teardown: {
      fly: flyTeardown,
      runtime: runtimeTeardowns,
    },
  };
}
