import { getRuntimeRedis } from "../runtime-redis";
import {
  encodeEventDataForRedis,
  seqKey,
  streamKey,
  turnKey,
  channelKey,
  turnProjectionKey,
  DEFAULT_MAX_EVENTS,
  EVENT_LOG_TTL_SECONDS,
  type TurnInfo,
  TERMINAL_WRITE_ATTEMPTS,
  turnCancellationKey,
  type TerminalEventPayload,
  type ForcedTerminalScope,
  type TurnEvent,
  forcedTerminalKey,
  TERMINAL_LOG_TTL_SECONDS,
  TerminalizationFencedError,
  decodeEventDataFromRedis,
} from "./event-codec";
import { publishScript, finalizeTurnScript, forceTerminalScript } from "./redis-scripts";

export const publishQueues = new Map<string, Promise<void>>();

function enqueuePublish(sessionId: string, data: Record<string, unknown>): Promise<void> {
  const prev = publishQueues.get(sessionId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const redis = getRuntimeRedis();
      const payload = JSON.stringify(encodeEventDataForRedis(data));
      await redis.eval(
        publishScript,
        5,
        seqKey(sessionId),
        streamKey(sessionId),
        turnKey(sessionId),
        channelKey(sessionId),
        turnProjectionKey(sessionId),
        String(DEFAULT_MAX_EVENTS),
        payload,
        String(EVENT_LOG_TTL_SECONDS),
        typeof data.turnId === "string" ? data.turnId : ""
      );
    })
    .finally(() => {
      if (publishQueues.get(sessionId) === next) {
        publishQueues.delete(sessionId);
      }
    });
  publishQueues.set(sessionId, next);
  return next;
}

export function enqueueTurnCompletion(
  sessionId: string,
  turn: Pick<TurnInfo, "turnId" | "ownerInstanceId">,
  data: Record<string, unknown>,
  expectedRawTurn = ""
): Promise<boolean> {
  const previous = publishQueues.get(sessionId) ?? Promise.resolve();
  let finalized = false;
  const next = previous
    .catch(() => {})
    .then(async () => {
      const payload = JSON.stringify(encodeEventDataForRedis(data));
      let terminalWrite: unknown;
      let terminalWriteError: unknown;
      for (let attempt = 1; attempt <= TERMINAL_WRITE_ATTEMPTS; attempt += 1) {
        try {
          terminalWrite = await getRuntimeRedis().eval(
            finalizeTurnScript,
            6,
            seqKey(sessionId),
            streamKey(sessionId),
            turnKey(sessionId),
            turnCancellationKey(sessionId, turn.turnId),
            channelKey(sessionId),
            turnProjectionKey(sessionId),
            String(DEFAULT_MAX_EVENTS),
            payload,
            String(EVENT_LOG_TTL_SECONDS),
            turn.turnId,
            turn.ownerInstanceId ?? "",
            expectedRawTurn
          );
          terminalWriteError = undefined;
          break;
        } catch (error) {
          terminalWriteError = error;
        }
      }
      if (terminalWriteError) throw terminalWriteError;
      const seq = Number(terminalWrite);
      finalized = Number.isFinite(seq) && seq > 0;
    })
    .finally(() => {
      if (publishQueues.get(sessionId) === next) {
        publishQueues.delete(sessionId);
      }
    });
  publishQueues.set(sessionId, next);
  return next.then(() => finalized);
}

export function enqueueForcedTerminal(sessionId: string, data: TerminalEventPayload, scope: ForcedTerminalScope, expectedTurnId: string): Promise<TurnEvent[]> {
  const previous = publishQueues.get(sessionId) ?? Promise.resolve();
  let terminalEvents: TurnEvent[] = [];
  const next = previous
    .catch(() => {})
    .then(async () => {
      let terminalWriteError: unknown;
      for (let attempt = 1; attempt <= TERMINAL_WRITE_ATTEMPTS; attempt += 1) {
        try {
          const result = await getRuntimeRedis().eval(
            forceTerminalScript,
            7,
            seqKey(sessionId),
            streamKey(sessionId),
            turnKey(sessionId),
            channelKey(sessionId),
            forcedTerminalKey(sessionId, scope.lifecycleId, expectedTurnId),
            scope.lifecycleKey,
            turnProjectionKey(sessionId),
            String(DEFAULT_MAX_EVENTS),
            JSON.stringify(encodeEventDataForRedis(data)),
            String(TERMINAL_LOG_TTL_SECONDS),
            String(Date.now()),
            scope.lifecycleId,
            expectedTurnId
          );
          const values = Array.isArray(result) ? result : [];
          const disposition = values[0];
          if (disposition === "FENCED") {
            throw new TerminalizationFencedError(`runtime lifecycle changed before terminalization for session ${sessionId}`);
          }
          const completionId = Number(values[1]);
          const completionEncoded = typeof values[2] === "string" ? values[2] : "";
          const terminalId = Number(values[3]);
          const terminalEncoded = typeof values[4] === "string" ? values[4] : "";
          if (!Number.isFinite(terminalId) || terminalId <= 0 || !terminalEncoded) {
            throw new Error(`invalid forced terminal response for session ${sessionId}`);
          }
          terminalEvents = [];
          if (Number.isFinite(completionId) && completionId > 0 && completionEncoded) {
            terminalEvents.push({ id: completionId, data: decodeEventDataFromRedis(JSON.parse(completionEncoded) as Record<string, unknown>) });
          }
          terminalEvents.push({ id: terminalId, data: decodeEventDataFromRedis(JSON.parse(terminalEncoded) as Record<string, unknown>) });
          terminalWriteError = undefined;
          break;
        } catch (error) {
          if (error instanceof TerminalizationFencedError) throw error;
          terminalWriteError = error;
        }
      }
      if (terminalWriteError) throw terminalWriteError;
    })
    .finally(() => {
      if (publishQueues.get(sessionId) === next) {
        publishQueues.delete(sessionId);
      }
    });
  publishQueues.set(sessionId, next);
  return next.then(() => {
    if (terminalEvents.length === 0) throw new Error(`missing terminal events for session ${sessionId}`);
    return terminalEvents;
  });
}

/** Append an event, fan-out to all live subscribers. */

export function publishEvent(sessionId: string, data: Record<string, unknown>): void {
  void enqueuePublish(sessionId, data);
}
