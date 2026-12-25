import { randomBytes } from "node:crypto";
import { getRuntimeRedis } from "./runtime-redis";
import {
  type TurnInfo,
  OWNER_INSTANCE_ID,
  turnKey,
  turnProjectionKey,
  serializeTurn,
  TURN_TTL_SECONDS,
  TurnInProgressError,
  type TurnFileDiff,
  EVENT_LOG_TTL_SECONDS,
  turnCancellationKey,
  type TurnTerminalStatus,
  parseTurn,
  HEARTBEAT_STALE_MS,
  type TurnStatusEnvelope,
  type TerminalEventPayload,
  type ForcedTerminalScope,
  type TurnEvent,
  channelKey,
  reapKey,
} from "./session-events/event-codec";
import { beginTurnScript, persistTurnProjectionScript, readTurnCancellationEnvelopeScript } from "./session-events/redis-scripts";
import { startHeartbeat, stopHeartbeat, deleteTurnIfUnchanged, reapDeadTurn } from "./session-events/heartbeat";
import { publishQueues, enqueueTurnCompletion, enqueueForcedTerminal } from "./session-events/event-stream";
import { localSubscribers } from "./session-events/replay";

/**
 * Start a new turn. Returns the assigned turnId. Throws if another turn is
 * already active (callers should translate this to HTTP 409 for the client).
 */

export async function beginTurn(sessionId: string, startedAt = Date.now()): Promise<TurnInfo> {
  const redis = getRuntimeRedis();
  const now = Date.now();
  const turnId = "t_" + randomBytes(4).toString("hex");
  const turn: TurnInfo = {
    turnId,
    active: true,
    startedAt,
    ownerInstanceId: OWNER_INSTANCE_ID,
    heartbeatAt: now,
  };
  const written = await redis.eval(beginTurnScript, 2, turnKey(sessionId), turnProjectionKey(sessionId), serializeTurn(turn), String(TURN_TTL_SECONDS));
  if (Number(written) !== 1) {
    const existing = await getActiveTurn(sessionId);
    if (!existing) {
      return beginTurn(sessionId, startedAt);
    }
    throw new TurnInProgressError(`turn ${existing?.turnId ?? "unknown"} still active on session ${sessionId}`);
  }
  startHeartbeat(sessionId, turnId);
  return turn;
}

/** Persist the newest known file projection for the active turn. Forced E2B
 * cleanup reads this O(1) instead of scanning and decoding the event stream. */

export async function persistTurnFileDiff(sessionId: string, turnId: string, fileDiff: TurnFileDiff[], opts: { final?: boolean } = {}): Promise<boolean> {
  const previous = publishQueues.get(sessionId) ?? Promise.resolve();
  let persisted = false;
  const normalized = fileDiff.map((file) => ({ ...file }));
  const next = previous
    .catch(() => {})
    .then(async () => {
      const written = await getRuntimeRedis().eval(
        persistTurnProjectionScript,
        2,
        turnKey(sessionId),
        turnProjectionKey(sessionId),
        turnId,
        JSON.stringify({
          turnId,
          fileDiff: normalized.length === 0 ? {} : normalized,
          emptyFileDiff: normalized.length === 0,
          authoritative: true,
          final: opts.final === true,
        }),
        String(EVENT_LOG_TTL_SECONDS),
        opts.final === true ? "1" : "0"
      );
      persisted = Number(written) === 1;
    })
    .finally(() => {
      if (publishQueues.get(sessionId) === next) publishQueues.delete(sessionId);
    });
  publishQueues.set(sessionId, next);
  await next;
  return persisted;
}

/** Request cancellation without releasing the turn lock. The producer owns
 * final cleanup so a cancelled SDK query cannot overlap with a new paid turn. */

export async function requestTurnCancellation(sessionId: string, turnId: string): Promise<void> {
  await getRuntimeRedis().set(turnCancellationKey(sessionId, turnId), "1", "EX", TURN_TTL_SECONDS);
}

export async function isTurnCancellationRequested(sessionId: string, turnId: string): Promise<boolean> {
  return (await getRuntimeRedis().get(turnCancellationKey(sessionId, turnId))) === "1";
}

export async function endTurn(
  sessionId: string,
  opts: {
    error?: string;
    turnId?: string;
    status?: TurnTerminalStatus;
    durationMs?: number;
    summary?: string;
    fileDiff?: TurnFileDiff[];
    diagnosticId?: string;
    code?: string;
    retryable?: boolean;
    stage?: string;
    source?: { kind: string; reason?: string; revision?: number };
    preview?: string;
    lifecycleRevision?: number;
    llmCallIds?: string[];
    reqId?: string;
  } = {}
): Promise<void> {
  const redis = getRuntimeRedis();
  let heartbeatTurnId = opts.turnId;
  try {
    const raw = await redis.get(turnKey(sessionId));
    const turn = parseTurn(raw);
    if (!turn) return;
    if (opts.turnId && turn.turnId !== opts.turnId) return;
    heartbeatTurnId ??= turn.turnId;
    const completedAt = Date.now();
    const terminalStatus = opts.status ?? (opts.error ? "failed" : "completed");
    const terminalSummary =
      opts.summary?.trim() ||
      (terminalStatus === "failed"
        ? "This run ended before openAtom received a detailed failure reason. The full activity history and saved work are preserved."
        : "");
    await enqueueTurnCompletion(sessionId, turn, {
      type: "turn_completed",
      __turnEnd: true,
      terminalStatus,
      error: opts.error,
      ...(terminalSummary ? { summary: terminalSummary } : {}),
      ...(opts.diagnosticId ? { diagnosticId: opts.diagnosticId } : {}),
      ...(opts.code ? { code: opts.code } : {}),
      ...(opts.retryable !== undefined ? { retryable: opts.retryable } : {}),
      ...(opts.stage ? { stage: opts.stage } : {}),
      ...(opts.source ? { source: opts.source } : {}),
      ...(opts.preview ? { preview: opts.preview } : {}),
      ...(opts.lifecycleRevision !== undefined ? { lifecycleRevision: opts.lifecycleRevision } : {}),
      ...(opts.llmCallIds ? { llmCallIds: opts.llmCallIds } : {}),
      ...(opts.reqId ? { reqId: opts.reqId } : {}),
      ...(opts.fileDiff !== undefined ? { fileDiff: opts.fileDiff.map((file) => ({ ...file })) } : {}),
      turnId: opts.turnId ?? turn?.turnId,
      turnStartedAt: turn.workStartedAt ?? turn.startedAt,
      durationMs: opts.durationMs ?? Math.max(0, completedAt - (turn.workStartedAt ?? turn.startedAt)),
    });
  } finally {
    // A terminal Redis outage must not leave a finished producer renewing the
    // turn lock forever. The turn-scoped stop cannot affect a newer owner; if
    // persistence failed, stale reaping will write the recovery terminal.
    if (heartbeatTurnId) stopHeartbeat(sessionId, heartbeatTurnId);
  }
}

export async function getActiveTurn(sessionId: string): Promise<TurnInfo | null> {
  const redis = getRuntimeRedis();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const raw = await redis.get(turnKey(sessionId));
    const turn = parseTurn(raw);
    if (!raw) return null;
    if (!turn) {
      await deleteTurnIfUnchanged(sessionId, raw);
      continue;
    }
    const heartbeatAt = turn.heartbeatAt ?? turn.startedAt;
    if (Date.now() - heartbeatAt <= HEARTBEAT_STALE_MS) return turn;
    await reapDeadTurn(sessionId, turn);
  }
  throw new Error(`active turn changed continuously for session ${sessionId}`);
}

/**
 * Reads active-turn identity and its cancellation marker as one stable Redis
 * snapshot. A turn can end and a new one can begin between ordinary GETs; in
 * that case retry with the new identity instead of attaching the old turn's
 * cancellation state to the new build.
 */

export async function getTurnStatusEnvelope(sessionId: string): Promise<TurnStatusEnvelope> {
  const inactive: TurnStatusEnvelope = {
    activeTurn: false,
    activeTurnId: null,
    activeTurnStartedAt: null,
    cancelling: false,
    cancellingTurnId: null,
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const activeTurn = await getActiveTurn(sessionId);
    if (!activeTurn) return inactive;

    const rawResult = await getRuntimeRedis().eval(
      readTurnCancellationEnvelopeScript,
      2,
      turnKey(sessionId),
      turnCancellationKey(sessionId, activeTurn.turnId),
      activeTurn.turnId
    );
    const result = Array.isArray(rawResult) ? rawResult : [];
    const identityStillCurrent = Number(result[0] ?? 0) === 1;
    if (!identityStillCurrent) continue;

    const cancelling = Number(result[1] ?? 0) === 1;
    return {
      activeTurn: true,
      activeTurnId: activeTurn.turnId,
      activeTurnStartedAt: activeTurn.workStartedAt ?? activeTurn.startedAt,
      cancelling,
      cancellingTurnId: cancelling ? activeTurn.turnId : null,
    };
  }

  // Continuous turn churn is rare. Prefer an unlocked current build over
  // leaking a cancellation marker from a superseded turn; the next poll will
  // reconcile the exact snapshot.
  const latestTurn = await getActiveTurn(sessionId);
  if (!latestTurn) return inactive;
  return {
    activeTurn: true,
    activeTurnId: latestTurn.turnId,
    activeTurnStartedAt: latestTurn.workStartedAt ?? latestTurn.startedAt,
    cancelling: false,
    cancellingTurnId: null,
  };
}

export async function terminalizeLog(
  sessionId: string,
  terminal: Pick<TerminalEventPayload, "code" | "message" | "restorable"> & Record<string, unknown>,
  scope: ForcedTerminalScope
): Promise<TurnEvent[]> {
  const expectedTurn = parseTurn(await getRuntimeRedis().get(turnKey(sessionId)));
  const expectedTurnId = expectedTurn?.turnId ?? "";
  const terminalPayload: TerminalEventPayload = {
    terminal: true,
    ...terminal,
  };
  const terminalEvents = await enqueueForcedTerminal(sessionId, terminalPayload, scope, expectedTurnId);
  // Only stop the heartbeat after the lifecycle + turn CAS has succeeded (or
  // returned the cached result of a previous successful write). A delayed
  // cleanup for an old sandbox must not silence a newer turn before Redis
  // rejects that cleanup as fenced.
  if (expectedTurnId) stopHeartbeat(sessionId, expectedTurnId);
  const channel = channelKey(sessionId);
  const handles = localSubscribers.get(channel);
  if (handles) {
    for (const sub of handles) {
      if ((sub.followedLifecycleId ?? null) !== scope.lifecycleId) continue;
      if ((sub.followedTurnId ?? null) !== (expectedTurnId || null)) continue;
      try {
        for (const event of terminalEvents) sub.send(event);
        sub.end();
      } catch {}
    }
    for (const sub of [...handles]) {
      if ((sub.followedLifecycleId ?? null) !== scope.lifecycleId) continue;
      if ((sub.followedTurnId ?? null) === (expectedTurnId || null)) handles.delete(sub);
    }
  }
  await getRuntimeRedis().del(reapKey(sessionId));
  return terminalEvents;
}

export type { TurnEvent } from "./session-events/event-codec";
export type { TerminalEventCode } from "./session-events/event-codec";
export type { TerminalEventPayload } from "./session-events/event-codec";
export type { TurnInfo } from "./session-events/event-codec";
export type { TurnStatusEnvelope } from "./session-events/event-codec";
export type { ForcedTerminalScope } from "./session-events/event-codec";
export type { EventLog } from "./session-events/event-codec";
export { sessionTurnKey } from "./session-events/event-codec";
export { isTerminalEvent } from "./session-events/event-codec";
export { shouldSkipHistoricalReplayEvent } from "./session-events/event-codec";
export { getCurrentTerminalEvent } from "./session-events/event-codec";
export type { TurnTerminalStatus } from "./session-events/event-codec";
export type { TurnFileDiff } from "./session-events/event-codec";
export { publishEvent } from "./session-events/event-stream";
export { subscribe } from "./session-events/replay";
export { getLog } from "./session-events/replay";
export { getCurrentEventSeq } from "./session-events/replay";
export { deleteLog } from "./session-events/replay";
export { TurnInProgressError } from "./session-events/event-codec";
export { TerminalizationFencedError } from "./session-events/event-codec";
