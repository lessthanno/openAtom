import type { StudioRuntimeOwner } from "@/modules/app/studio-stream-probe";
import { getRuntimeRedis } from "./runtime-redis";
import { TerminalizationFencedError, terminalizeLog, type TerminalEventCode, type TurnEvent } from "./session-events";
import {
  type SessionRecord,
  hsetSessionFields,
  ALL_SESSIONS_KEY,
  userSessionsKey,
  decodeSession,
  sessionKey,
  MAX_SESSION_AGE_MS,
  SESSION_TTL_SECONDS,
  type SessionState,
} from "./runtime-sessions/session-record";
import {
  touchSessionIfCurrentScript,
  markSessionStateIfCurrentScript,
  setPrebuildPassedIfCurrentScript,
  updateSessionRuntimeIfCurrentScript,
  claimStudioRuntimeAdmissionScript,
  expireIdleSessionIfCurrentScript,
  incrementTurnIfCurrentScript,
  deleteSessionIfCurrentScript,
} from "./runtime-sessions/redis-scripts";

export async function createSession(
  record: Omit<SessionRecord, "createdAt" | "lastActiveAt" | "turnCount" | "state"> & Partial<Pick<SessionRecord, "state">>
): Promise<SessionRecord> {
  const now = Date.now();
  const full: SessionRecord = {
    ...record,
    state: record.state ?? "active",
    turnCount: 0,
    createdAt: now,
    lastActiveAt: now,
    generation: record.generation ?? 0,
    ownerKind: record.ownerKind ?? "idle",
    ownerId: record.ownerId ?? null,
  };
  const redis = getRuntimeRedis();
  await hsetSessionFields(record.sessionId, { ...full });
  await redis.zadd(ALL_SESSIONS_KEY, now, record.sessionId);
  if (record.userId) {
    await redis.zadd(userSessionsKey(record.userId), now, record.sessionId);
  }
  return full;
}

export async function getSession(sessionId: string): Promise<SessionRecord | null> {
  const redis = getRuntimeRedis();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const rec = decodeSession(await redis.hgetall(sessionKey(sessionId)));
    if (!rec) return null;
    const now = Date.now();
    if (now - rec.lastActiveAt > MAX_SESSION_AGE_MS) {
      if (rec.ownerKind === "build" || rec.ownerKind === "preview") {
        const touched = await touchSessionIfCurrent(sessionId, rec.sandboxId, now);
        if (!touched) continue;
        rec.lastActiveAt = now;
        return rec;
      }
      const result = await expireSession(sessionId, rec.sandboxId, "Session expired.", rec.generation);
      if (result.expired) return null;
      // The record changed after our stale read. Retry against the replacement
      // lifecycle instead of reporting it missing or mutating it with stale state.
      continue;
    }
    const touched = await touchSessionIfCurrent(sessionId, rec.sandboxId, now);
    if (!touched) continue;
    rec.lastActiveAt = now;
    return rec;
  }
  throw new Error(`runtime lifecycle changed continuously for session ${sessionId}`);
}

async function touchSessionIfCurrent(sessionId: string, expectedLifecycleId: string, now = Date.now()): Promise<boolean> {
  const changed = await getRuntimeRedis().eval(
    touchSessionIfCurrentScript,
    1,
    sessionKey(sessionId),
    expectedLifecycleId,
    String(now),
    String(SESSION_TTL_SECONDS)
  );
  return Number(changed) === 1;
}

/** Mutate runtime state only if the caller still owns the same sandbox
 * generation it observed before starting an asynchronous operation. */

export async function markSessionStateIfCurrent(sessionId: string, state: SessionState, expectedLifecycleId: string): Promise<boolean> {
  const changed = await getRuntimeRedis().eval(
    markSessionStateIfCurrentScript,
    1,
    sessionKey(sessionId),
    expectedLifecycleId,
    state,
    String(Date.now()),
    String(SESSION_TTL_SECONDS)
  );
  return Number(changed) === 1;
}

/** Persist publish-readiness only for the sandbox generation that performed
 * the isolated build. A stale callback from a replaced E2B runtime must never
 * mark the replacement source ready (or clear its readiness). */

export async function setPrebuildPassedIfCurrent(sessionId: string, expectedLifecycleId: string, passed: boolean | undefined): Promise<boolean> {
  const changed = await getRuntimeRedis().eval(
    setPrebuildPassedIfCurrentScript,
    1,
    sessionKey(sessionId),
    expectedLifecycleId,
    passed === undefined ? "" : passed ? "1" : "0",
    String(Date.now()),
    String(SESSION_TTL_SECONDS)
  );
  return Number(changed) === 1;
}

export async function updateSessionRuntime(
  sessionId: string,
  expectedLifecycleId: string,
  fields: Pick<SessionRecord, "sandboxId" | "previewUrl" | "workDir"> & Partial<Pick<SessionRecord, "state" | "originSid">>
): Promise<boolean> {
  const changed = await getRuntimeRedis().eval(
    updateSessionRuntimeIfCurrentScript,
    1,
    sessionKey(sessionId),
    expectedLifecycleId,
    fields.sandboxId,
    fields.previewUrl,
    fields.workDir,
    fields.state ?? "active",
    String(Date.now()),
    fields.originSid ?? "",
    String(SESSION_TTL_SECONDS)
  );
  return Number(changed) === 1;
}

export async function setSessionOwner(sessionId: string, owner: { userId?: string | null; buildSessionId?: string | null }): Promise<void> {
  await hsetSessionFields(sessionId, {
    ...(owner.userId ? { userId: owner.userId } : {}),
    ...(owner.buildSessionId ? { buildSessionId: owner.buildSessionId } : {}),
    lastActiveAt: Date.now(),
  });
}

export async function claimStudioRuntimeAdmission(
  sessionId: string,
  owner: Extract<StudioRuntimeOwner, { ownerKind: "build" | "preview" }>,
  expectedLifecycleId = ""
): Promise<number | null> {
  const next = await getRuntimeRedis().eval(
    claimStudioRuntimeAdmissionScript,
    1,
    sessionKey(sessionId),
    expectedLifecycleId,
    owner.ownerKind,
    owner.ownerId,
    String(Date.now()),
    String(SESSION_TTL_SECONDS)
  );
  const generation = Number(next);
  return generation >= 0 ? generation : null;
}

export async function expireSession(
  sessionId: string,
  expectedLifecycleId: string,
  reason = "Runtime session expired.",
  observedGeneration?: number
): Promise<{ expired: boolean; events: TurnEvent[] }> {
  const marked = await getRuntimeRedis()
    .eval(
      expireIdleSessionIfCurrentScript,
      2,
      sessionKey(sessionId),
      `atoms:session:${sessionId}:turn`,
      expectedLifecycleId,
      observedGeneration == null ? "" : String(observedGeneration),
      String(Date.now()),
      String(SESSION_TTL_SECONDS)
    )
    .then((value) => Number(value) === 1)
    .catch(() => false);
  if (!marked) return { expired: false, events: [] };
  try {
    const events = await deleteSession(sessionId, {
      expectedLifecycleId,
      terminalizeEvents: true,
      code: "SESSION_EXPIRED",
      reason,
      restorable: true,
    });
    return { expired: events.length > 0, events };
  } catch (error) {
    if (error instanceof TerminalizationFencedError) return { expired: false, events: [] };
    throw error;
  }
}

export async function incrementTurn(sessionId: string, expectedLifecycleId: string): Promise<number | null> {
  const next = await getRuntimeRedis().eval(
    incrementTurnIfCurrentScript,
    1,
    sessionKey(sessionId),
    expectedLifecycleId,
    String(Date.now()),
    String(SESSION_TTL_SECONDS)
  );
  const value = Number(next);
  return value >= 0 ? value : null;
}

export async function deleteSession(
  sessionId: string,
  opts: {
    expectedLifecycleId: string;
    terminalizeEvents?: boolean;
    code?: TerminalEventCode;
    reason?: string;
    restorable?: boolean;
  }
): Promise<TurnEvent[]> {
  const redis = getRuntimeRedis();
  const raw = await redis.hgetall(sessionKey(sessionId));
  const rec = decodeSession(raw);
  if (!rec || rec.sandboxId !== opts.expectedLifecycleId) return [];
  let terminalEvents: TurnEvent[] = [];
  if (opts.terminalizeEvents) {
    terminalEvents = await terminalizeLog(
      sessionId,
      {
        code: opts.code ?? "RUNTIME_CLOSED",
        message: opts.reason ?? "Runtime session closed.",
        restorable: opts.restorable ?? true,
      },
      { lifecycleId: opts.expectedLifecycleId, lifecycleKey: sessionKey(sessionId) }
    );
  }
  await redis.eval(
    deleteSessionIfCurrentScript,
    4,
    sessionKey(sessionId),
    `atoms:session:${sessionId}:turn`,
    ALL_SESSIONS_KEY,
    rec.userId ? userSessionsKey(rec.userId) : `${sessionKey(sessionId)}:unused-user-index`,
    opts.expectedLifecycleId,
    sessionId,
    rec.userId ?? ""
  );
  return terminalEvents;
}

export async function setDeployInfo(sessionId: string, info: { flyAppName: string; deployedUrl: string }): Promise<void> {
  await hsetSessionFields(sessionId, {
    flyAppName: info.flyAppName,
    deployedUrl: info.deployedUrl,
    lastActiveAt: Date.now(),
  });
}

export async function gcSessions(): Promise<string[]> {
  const redis = getRuntimeRedis();
  const now = Date.now();
  const stale: string[] = [];
  const ids = await redis.zrange(ALL_SESSIONS_KEY, 0, -1);
  for (const id of ids) {
    const raw = await redis.hgetall(sessionKey(id));
    const rec = decodeSession(raw);
    if (!rec) {
      stale.push(id);
      await redis.zrem(ALL_SESSIONS_KEY, id);
      continue;
    }
    if (now - rec.lastActiveAt > MAX_SESSION_AGE_MS) {
      const expired = await expireSession(id, rec.sandboxId, "Session expired.", rec.generation);
      if (expired.expired) stale.push(id);
    }
  }
  return stale;
}

export async function listSessions(userId?: string): Promise<SessionRecord[]> {
  const redis = getRuntimeRedis();
  const indexKey = userId ? userSessionsKey(userId) : ALL_SESSIONS_KEY;
  const ids = await redis.zrevrange(indexKey, 0, 99);
  const sessions: SessionRecord[] = [];
  for (const id of ids) {
    const session = await getSession(id);
    if (session) {
      sessions.push(session);
    } else {
      await redis.zrem(indexKey, id);
    }
  }
  return sessions;
}

export type { SessionState } from "./runtime-sessions/session-record";
export type { SessionRecord } from "./runtime-sessions/session-record";
