import { sseStream } from "@/lib/app-runtime";
import { getSession, markSessionStateIfCurrent, type SessionRecord } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { beginTurn, endTurn, getActiveTurn, getLog, TurnInProgressError } from "@/lib/session-events";
import { type BuildQuotaReservation } from "@/modules/quota/build-quota.service";
import { BadRequestException, HttpException, HttpStatus } from "@nestjs/common";
import { randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { BuildAppDto } from "../dto";
import { acquireStudioRuntimeLease, studioRuntimeLeaseKey } from "../studio-runtime-lease";
import {
  activeTurnRequestAction,
  isStudioRuntimeReadyForBuildTurn,
  resolveBuildTurnRestoreRef,
  shouldRequireSavedSnapshotForBuildSessionRestore,
  shouldReuseLiveRuntimeForRestoreOnlyTurn,
  studioBuildSseHeaders,
} from "../studio-turn-support";
import { type AppBuildResources } from "./resources";
import { openStream } from "./build-stream";
import { resolveBuildLockKey, reapSettledOverlappingTurn, prepareBuildSessionBeforeTurn, persistBuildSessionBeforeTurn } from "./admission";
import { resolveBuildSession } from "./resolve-session";

export async function startBuildTurn(
  resources: AppBuildResources,
  body: BuildAppDto,
  opts: { userId: string; reservation: BuildQuotaReservation | null }
): Promise<{ stream: Readable; headers: Record<string, string> }> {
  const requestStartedAt = Date.now();
  const { message, restoreFromSid, buildSessionId, env, requestedSessionId, buildSessionRuntimeId, buildSessionBuiltAgentId, existingSession } =
    await resolveBuildSession(resources, body, opts.userId);
  const activeTurnSessionId = buildSessionRuntimeId ?? requestedSessionId;
  const existingActiveTurn = activeTurnSessionId ? await getActiveTurn(activeTurnSessionId) : null;
  const runtimeSessionId =
    existingSession?.sessionId ?? (activeTurnSessionId && existingActiveTurn ? activeTurnSessionId : `s_${randomBytes(8).toString("hex")}`);
  const existingLog = await getLog(runtimeSessionId);
  const resumeFromId = existingLog && existingLog.events.length > 0 ? (existingLog.events[existingLog.events.length - 1]?.id ?? 0) : 0;

  const reconnectActiveTurn = (
    sessionId: string,
    fromEventId: number,
    reconnectMessage: string,
    currentTurnId?: string
  ): { stream: Readable; headers: Record<string, string> } => {
    const headers = studioBuildSseHeaders(sessionId, currentTurnId);
    if (body.asyncStart) {
      return {
        stream: sseStream(async (send) => {
          send({
            sessionId,
            phase: "build-in-progress",
            message: reconnectMessage,
          });
        }),
        headers,
      };
    }
    const response = openStream(resources, sessionId, fromEventId, {
      userId: opts.userId,
    });
    return {
      stream: response.stream,
      headers: {
        ...response.headers,
        ...studioBuildSseHeaders(sessionId, currentTurnId),
      },
    };
  };

  const rejectOverlappingMessageTurn = (): never => {
    throw new HttpException(
      {
        code: "BUILD_IN_PROGRESS",
        message: "The current build is still running. Wait for it to finish, then send this instruction again.",
      },
      HttpStatus.CONFLICT
    );
  };

  if (
    shouldReuseLiveRuntimeForRestoreOnlyTurn({
      message,
      requestedSessionId,
      restoreFromSid,
      buildSessionId,
      existingSession,
    })
  ) {
    if (existingSession?.state === "expired" || existingSession?.state === "restoring") {
      await markSessionStateIfCurrent(runtimeSessionId, "active", existingSession.sandboxId).catch(() => false);
      existingSession.state = "active";
    }
    return reconnectActiveTurn(
      runtimeSessionId,
      resumeFromId,
      "Runtime sandbox is already open. Reconnecting to the existing preview.",
      existingActiveTurn?.turnId
    );
  }

  if (existingActiveTurn && activeTurnSessionId) {
    const reapedZombie = await reapSettledOverlappingTurn(resources, {
      sessionId: activeTurnSessionId,
      turnId: existingActiveTurn.turnId,
      buildSessionId,
    });
    if (!reapedZombie) {
      if (activeTurnRequestAction(message) === "reject-new-message") {
        rejectOverlappingMessageTurn();
      }
      return reconnectActiveTurn(
        runtimeSessionId,
        resumeFromId,
        "Build is already running. Reconnecting to the existing runtime session.",
        existingActiveTurn.turnId
      );
    }
  }

  // An empty request is only valid for the two reconnect branches above.
  // If their durable runtime/turn state is gone, never fall through to
  // beginTurn(): a browser refresh with a stale session id must not create a
  // new SSE task or a new paid model execution. Preview recovery has its own
  // idempotent JSON endpoint and snapshot/lease boundary.
  if (!message) {
    throw new BadRequestException({
      code: "BUILD_STREAM_NOT_ACTIVE",
      message: "No active build task exists for this session. Restore Preview with /api/app/:id/runtime/restore.",
    });
  }

  if (
    shouldRequireSavedSnapshotForBuildSessionRestore({
      message,
      restoreFromSid,
      buildSessionId,
    })
  ) {
    const snapshotOwners = [{ buildSessionId: buildSessionId! }, ...(buildSessionBuiltAgentId ? [{ agentId: buildSessionBuiltAgentId }] : [])];
    const snapshotCount = await resources.prisma.appSnapshot.count({
      where: { OR: snapshotOwners },
    });
    if (snapshotCount === 0) {
      throw new BadRequestException({
        code: "SNAPSHOT_REQUIRED",
        message: "No saved code snapshot exists for this Studio session yet.",
      });
    }
  }

  const buildSessionPlan = await prepareBuildSessionBeforeTurn(resources, {
    userId: opts.userId,
    buildSessionId,
    createIfMissing: false,
  });

  const buildLockKey = resolveBuildLockKey(resources, {
    userId: opts.userId,
    buildSessionId,
    restoreFromSid,
    requestedSessionId: activeTurnSessionId,
    message,
  });
  const buildLockTtlMs = requestedSessionId || restoreFromSid || buildSessionId ? 120_000 : 10_000;
  const runtimeRedis = getRuntimeRedis();
  let buildLock = await runtimeRedis.set(buildLockKey, runtimeSessionId, "PX", buildLockTtlMs, "NX");
  if (buildLock !== "OK") {
    const lockedRuntimeSessionId = await runtimeRedis.get(buildLockKey).catch(() => null);
    const lockedActiveTurn = lockedRuntimeSessionId?.startsWith("s_") ? await getActiveTurn(lockedRuntimeSessionId) : null;
    if (lockedActiveTurn && lockedRuntimeSessionId) {
      const reapedZombie = await reapSettledOverlappingTurn(resources, {
        sessionId: lockedRuntimeSessionId,
        turnId: lockedActiveTurn.turnId,
        buildSessionId,
      });
      if (reapedZombie) {
        await runtimeRedis.del(buildLockKey).catch(() => {});
        buildLock = await runtimeRedis.set(buildLockKey, runtimeSessionId, "PX", buildLockTtlMs, "NX");
      }
    }
  }
  if (buildLock !== "OK") {
    if (activeTurnRequestAction(message) === "reject-new-message") {
      rejectOverlappingMessageTurn();
    }
    const lockedRuntimeSessionId = await runtimeRedis.get(buildLockKey).catch(() => null);
    if (lockedRuntimeSessionId?.startsWith("s_")) {
      const lockedActiveTurn = await getActiveTurn(lockedRuntimeSessionId);
      const headers = studioBuildSseHeaders(lockedRuntimeSessionId, lockedActiveTurn?.turnId);
      if (body.asyncStart) {
        return {
          stream: sseStream(async (send) => {
            send({
              sessionId: lockedRuntimeSessionId,
              phase: "build-in-progress",
              message: "Build is already starting. Reusing the existing runtime session.",
            });
          }),
          headers,
        };
      }

      const lockedLog = await getLog(lockedRuntimeSessionId);
      const lockedResumeFromId = lockedLog && lockedLog.events.length > 0 ? (lockedLog.events[lockedLog.events.length - 1]?.id ?? 0) : 0;
      const response = openStream(resources, lockedRuntimeSessionId, lockedResumeFromId, {
        userId: opts.userId,
      });
      return {
        stream: response.stream,
        headers: {
          ...response.headers,
          ...studioBuildSseHeaders(lockedRuntimeSessionId, lockedActiveTurn?.turnId),
        },
      };
    }
    throw new HttpException(
      {
        code: "BUILD_IN_PROGRESS",
        message: "A build is already starting for this app. Please wait.",
      },
      HttpStatus.TOO_MANY_REQUESTS
    );
  }

  const runtimeLeaseRef = buildSessionId ?? requestedSessionId ?? restoreFromSid ?? runtimeSessionId;
  let runtimeLease;
  try {
    runtimeLease = await acquireStudioRuntimeLease(runtimeRedis, studioRuntimeLeaseKey(opts.userId, runtimeLeaseRef), {
      ttlMs: 120_000,
      renewIntervalMs: 40_000,
      tokenFactory: () => `build:${randomUUID()}`,
    });
    if (!runtimeLease) throw new HttpException({ code: "RUNTIME_BUSY", message: "The app runtime is busy. Please retry shortly." }, HttpStatus.CONFLICT);
  } catch (error) {
    await runtimeRedis.del(buildLockKey).catch(() => {});
    throw error;
  }

  let turnExistingSession: SessionRecord | null;
  let turnRestoreFromSid: string | null;
  try {
    // Preview may have finished between the first lookup and acquiring the lease.
    turnExistingSession = activeTurnSessionId ? await getSession(activeTurnSessionId) : null;
    if (turnExistingSession?.sandboxId !== existingSession?.sandboxId || turnExistingSession?.generation !== existingSession?.generation) {
      throw new HttpException({ code: "RUNTIME_CHANGED", message: "The app runtime changed. Please retry." }, HttpStatus.CONFLICT);
    }
    const runtimeReady = isStudioRuntimeReadyForBuildTurn(turnExistingSession);
    let hasRestorableTurnSnapshot = false;
    if (!restoreFromSid && !runtimeReady && buildSessionId) {
      hasRestorableTurnSnapshot = Boolean(
        await resources.refs.findRestorableSnapshotId({
          requestedRef: buildSessionId,
          buildSessionId,
        })
      );
    }
    turnRestoreFromSid = resolveBuildTurnRestoreRef({
      explicitRestoreFromSid: restoreFromSid,
      buildSessionId,
      hasExistingRuntime: runtimeReady,
      hasRestorableSnapshot: hasRestorableTurnSnapshot,
    });
    if (!turnExistingSession && turnRestoreFromSid && message) {
      throw new HttpException({
        code: "STUDIO_RUNTIME_INTERRUPTED",
        message: "Reopen Preview before editing. Restoring source alone does not recover local records.",
      }, HttpStatus.CONFLICT);
    }
  } catch (error) {
    await runtimeLease.release().catch(() => {});
    await runtimeRedis.del(buildLockKey).catch(() => {});
    throw error;
  }

  try {
    await persistBuildSessionBeforeTurn(resources, {
      plan: buildSessionPlan,
      expectedRuntimeSessionId: buildSessionRuntimeId,
      userId: opts.userId,
      runtimeSessionId,
      message,
    });
  } catch (e) {
    await runtimeLease.release().catch(() => {});
    await runtimeRedis.del(buildLockKey).catch(() => {});
    throw e;
  }

  let turnId: string;
  try {
    const turn = await beginTurn(runtimeSessionId, requestStartedAt);
    turnId = turn.turnId;
  } catch (e) {
    if (e instanceof TurnInProgressError) {
      const currentTurn = await getActiveTurn(runtimeSessionId);
      const reapedZombie =
        currentTurn &&
        (await reapSettledOverlappingTurn(resources, {
          sessionId: runtimeSessionId,
          turnId: currentTurn.turnId,
          buildSessionId,
        }));
      if (reapedZombie) {
        try {
          const retried = await beginTurn(runtimeSessionId, requestStartedAt);
          turnId = retried.turnId;
        } catch (retryError) {
          await runtimeLease.release().catch(() => {});
          await runtimeRedis.del(buildLockKey).catch(() => {});
          if (retryError instanceof TurnInProgressError) {
            if (activeTurnRequestAction(message) === "reject-new-message") {
              rejectOverlappingMessageTurn();
            }
            const stillActive = await getActiveTurn(runtimeSessionId);
            return reconnectActiveTurn(
              runtimeSessionId,
              resumeFromId,
              "Previous turn is still running. Reconnecting to the existing runtime session.",
              stillActive?.turnId
            );
          }
          throw retryError;
        }
      } else {
        await runtimeLease.release().catch(() => {});
        await runtimeRedis.del(buildLockKey).catch(() => {});
        if (activeTurnRequestAction(message) === "reject-new-message") {
          rejectOverlappingMessageTurn();
        }
        return reconnectActiveTurn(
          runtimeSessionId,
          resumeFromId,
          "Previous turn is still running. Reconnecting to the existing runtime session.",
          currentTurn?.turnId
        );
      }
    } else {
      await runtimeLease.release().catch(() => {});
      await runtimeRedis.del(buildLockKey).catch(() => {});
      throw e;
    }
  }

  // Never start model work until the charge and unexpired lease are both durable.
  try {
    await opts.reservation?.commit();
  } catch (error) {
    await opts.reservation?.refund();
    await endTurn(runtimeSessionId, { turnId, status: "failed", error: "Build admission failed." }).catch(() => {});
    await runtimeLease.release().catch(() => {});
    await runtimeRedis.del(buildLockKey).catch(() => {});
    throw error;
  }
  void resources.turns
    .runBuildTurnTask({
      reservation: opts.reservation,
      runtimeSessionId,
      turnId,
      session: turnExistingSession,
      message,
      restoreFromSid: turnRestoreFromSid,
      env,
      userId: opts.userId,
      buildSessionId,
      history: body.history ?? [],
      planningRetry: body.planningRetry,
      // A persisted owner binding lets answers and cancellation resolve the
      // provisional runtime ID before a sandbox SessionRecord exists.
      planBeforeWorkspace: Boolean(buildSessionPlan && !buildSessionBuiltAgentId && !turnExistingSession && !turnRestoreFromSid),
    })
    .catch(async (error) => {
      // Startup and worker failures can escape before a TurnContext exists.
      // A previously settled receipt cannot be refunded or released twice.
      await opts.reservation?.fail();
      await endTurn(runtimeSessionId, { turnId, status: "failed", error: "STUDIO_RUN_FAILED" }).catch(() => {});
      resources.log.error({ err: error, sid: runtimeSessionId }, "detached build turn failed");
    })
    .finally(() => {
      void opts.reservation?.release();
      void runtimeLease.release().catch(() => {});
      void runtimeRedis.del(buildLockKey).catch(() => {});
    })
    .catch((error) => resources.log.error({ err: error, sid: runtimeSessionId }, "build cleanup failed"));

  const headers = studioBuildSseHeaders(runtimeSessionId, turnId);

  if (body.asyncStart) {
    return {
      stream: sseStream(async (send) => {
        send({ sessionId: runtimeSessionId });
      }),
      headers,
    };
  }

  const response = openStream(resources, runtimeSessionId, resumeFromId, { userId: opts.userId });
  return {
    stream: response.stream,
    headers: {
      ...response.headers,
      ...studioBuildSseHeaders(runtimeSessionId, turnId),
    },
  };
}
