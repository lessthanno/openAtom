import { getRuntimeRedis, getRuntimeSubscriberRedis } from "../runtime-redis";
import {
  type SubscriberHandle,
  channelKey,
  type TurnEvent,
  decodeEventDataFromRedis,
  seqKey,
  streamKey,
  decodeStreamEntry,
  turnKey,
  type EventLog,
  parseTurn,
  HEARTBEAT_STALE_MS,
  getCurrentTerminalEvent,
  DEFAULT_MAX_EVENTS,
  reapKey,
  turnProjectionKey,
} from "./event-codec";
import { readLogSnapshotScript } from "./redis-scripts";
import { deleteTurnIfUnchanged, reapDeadTurn, stopHeartbeat } from "./heartbeat";

export const localSubscribers = new Map<string, Set<SubscriberHandle>>();

const subscribedChannels = new Set<string>();

async function ensureSubscribed(sessionId: string): Promise<void> {
  const channel = channelKey(sessionId);
  if (subscribedChannels.has(channel)) return;
  const sub = getRuntimeSubscriberRedis();
  if (subscribedChannels.size === 0) {
    sub.on("message", (receivedChannel, message) => {
      const handles = localSubscribers.get(receivedChannel);
      if (!handles || handles.size === 0) return;
      try {
        const event = JSON.parse(message) as TurnEvent;
        event.data = decodeEventDataFromRedis(event.data);
        for (const handle of handles) {
          try {
            handle.send(event);
          } catch {
            /* subscriber cleanup happens on stream close */
          }
        }
      } catch {
        /* ignore malformed pubsub payload */
      }
    });
  }
  await sub.subscribe(channel);
  subscribedChannels.add(channel);
}

function eventBelongsToFollowedTurn(event: TurnEvent, followedTurnId: string | null): boolean {
  if (!followedTurnId) return true;
  const eventTurnId = typeof event.data.turnId === "string" ? event.data.turnId : null;
  return !eventTurnId || eventTurnId === followedTurnId;
}

async function readReplayEvents(sessionId: string, fromId: number, followedTurnId: string | null): Promise<{ safeFromId: number; events: TurnEvent[] }> {
  const redis = getRuntimeRedis();
  const rawCurrentSeq = await redis.get(seqKey(sessionId));
  const currentSeq = Number(rawCurrentSeq ?? "0");
  const safeFromId = Number.isFinite(fromId) && fromId <= currentSeq ? fromId : 0;
  const entries = await redis.xrange(streamKey(sessionId), "-", "+");
  const events: TurnEvent[] = [];
  for (const entry of entries) {
    const event = decodeStreamEntry(entry);
    if (!event || event.id <= safeFromId || !eventBelongsToFollowedTurn(event, followedTurnId)) continue;
    events.push(event);
  }
  return { safeFromId, events };
}

/**
 * Add an SSE subscriber. `fromId` controls replay — events with `id > fromId`
 * are pushed first (catch-up), then the subscriber receives live events as
 * they arrive. Returns an unsubscribe function.
 */

export function subscribe(
  sessionId: string,
  fromId: number,
  handle: SubscriberHandle,
  options: { followedTurnId?: string | null; followedLifecycleId?: string | null } = {}
): () => void {
  const channel = channelKey(sessionId);
  const deliveredIds = new Set<number>();
  const pending = new Map<number, TurnEvent>();
  let state: "replaying" | "live" | "closed" = "replaying";
  let endRequested = false;
  let safeFromId = fromId;
  const deliver = (ev: TurnEvent) => {
    if (state === "closed") return;
    if (ev.id <= safeFromId || deliveredIds.has(ev.id)) return;
    if (!eventBelongsToFollowedTurn(ev, options.followedTurnId ?? null)) return;
    const eventLifecycleId = typeof ev.data.lifecycleId === "string" ? ev.data.lifecycleId : null;
    if (options.followedLifecycleId && eventLifecycleId && eventLifecycleId !== options.followedLifecycleId) return;
    deliveredIds.add(ev.id);
    handle.send(ev);
  };
  const close = () => {
    if (state === "closed") return;
    state = "closed";
    pending.clear();
    handle.end();
  };
  const wrapped: SubscriberHandle = {
    send: (ev) => {
      if (state === "closed") return;
      if (state === "replaying") {
        pending.set(ev.id, ev);
        return;
      }
      deliver(ev);
    },
    end: () => {
      if (state === "closed") return;
      if (state === "replaying") {
        endRequested = true;
        return;
      }
      close();
    },
    followedTurnId: options.followedTurnId ?? null,
    followedLifecycleId: options.followedLifecycleId ?? null,
  };
  let handles = localSubscribers.get(channel);
  if (!handles) {
    handles = new Set();
    localSubscribers.set(channel, handles);
  }
  handles.add(wrapped);
  const replayAndSubscribe = async () => {
    // Subscribe first, then replay. If we replay before subscribing, any event
    // published in the small gap between XRANGE and SUBSCRIBE is lost to this
    // reconnecting client. `deliveredIds` makes the subscribe-then-replay order
    // safe: live pub/sub frames that also appear in the replay are deduped.
    await ensureSubscribed(sessionId);
    const replay = await readReplayEvents(sessionId, fromId, options.followedTurnId ?? null);
    safeFromId = replay.safeFromId;
    for (const event of replay.events) pending.set(event.id, event);
    const ordered = [...pending.values()].sort((a, b) => a.id - b.id);
    pending.clear();
    for (const event of ordered) deliver(event);
    if (state === "closed") return;
    state = "live";
    if (endRequested) close();
  };
  replayAndSubscribe().catch((error) => {
    if (state === "closed") return;
    try {
      handle.send({
        id: 0,
        data: { error: error instanceof Error ? error.message : String(error) },
      });
      close();
    } catch {
      /* ignore */
    }
  });
  return () => {
    const current = localSubscribers.get(channel);
    current?.delete(wrapped);
    state = "closed";
    pending.clear();
  };
}

async function readLogSnapshot(sessionId: string): Promise<{ currentSeq: number; rawTurn: string; entries: [string, string[]][] }> {
  const result = await getRuntimeRedis().eval(readLogSnapshotScript, 3, seqKey(sessionId), streamKey(sessionId), turnKey(sessionId));
  const values = Array.isArray(result) ? result : [];
  const currentSeq = Number(values[0] ?? "0");
  const rawTurn = typeof values[1] === "string" ? values[1] : "";
  const entries = Array.isArray(values[2]) ? (values[2] as [string, string[]][]) : [];
  return {
    currentSeq: Number.isFinite(currentSeq) ? currentSeq : 0,
    rawTurn,
    entries,
  };
}

export async function getLog(sessionId: string): Promise<EventLog | undefined> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const snapshot = await readLogSnapshot(sessionId);
    const currentTurn = parseTurn(snapshot.rawTurn);
    if (snapshot.rawTurn && !currentTurn) {
      await deleteTurnIfUnchanged(sessionId, snapshot.rawTurn);
      continue;
    }
    if (currentTurn) {
      const heartbeatAt = currentTurn.heartbeatAt ?? currentTurn.startedAt;
      if (Date.now() - heartbeatAt > HEARTBEAT_STALE_MS) {
        // Whether this worker wins the terminal CAS or observes a turn that
        // another worker already replaced, the snapshot is stale and cannot
        // be returned as the active identity.
        await reapDeadTurn(sessionId, currentTurn);
        continue;
      }
    }

    const events = snapshot.entries.map(decodeStreamEntry).filter((event): event is TurnEvent => Boolean(event));
    if (!currentTurn && events.length === 0) return undefined;
    // A terminal event only describes the current session state when it is the
    // latest event. Older terminal events belong to completed/abandoned turns
    // and must not hide a newer successful turn during refresh replay.
    // The Lua snapshot makes events, sequence, and current turn one Redis
    // observation, so openStream can subscribe from currentSeq without a gap.
    const terminalEvent = currentTurn ? null : getCurrentTerminalEvent(events);
    return {
      sessionId,
      events,
      currentSeq: snapshot.currentSeq,
      terminalEvent,
      currentTurn,
      pastTurns: [],
      maxEvents: DEFAULT_MAX_EVENTS,
    };
  }
  throw new Error(`event log changed continuously for session ${sessionId}`);
}

export async function getCurrentEventSeq(sessionId: string): Promise<number> {
  const raw = await getRuntimeRedis().get(seqKey(sessionId));
  const n = Number(raw ?? "0");
  return Number.isFinite(n) ? n : 0;
}

/** Drop entire log (called on forced cleanup). Ends all subscribers. */

export async function deleteLog(sessionId: string): Promise<void> {
  stopHeartbeat(sessionId);
  const channel = channelKey(sessionId);
  const handles = localSubscribers.get(channel);
  if (handles) {
    for (const sub of handles) {
      try {
        sub.end();
      } catch {}
    }
    handles.clear();
  }
  await getRuntimeRedis().del(streamKey(sessionId), seqKey(sessionId), turnKey(sessionId), reapKey(sessionId), turnProjectionKey(sessionId));
}
