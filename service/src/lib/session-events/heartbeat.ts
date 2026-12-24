import { getRuntimeRedis } from "../runtime-redis";
import { refreshHeartbeatScript } from "./redis-scripts";
import { turnKey, OWNER_INSTANCE_ID, TURN_TTL_SECONDS, HEARTBEAT_INTERVAL_MS, type TurnInfo, HEARTBEAT_STALE_MS, serializeTurn } from "./event-codec";
import { enqueueTurnCompletion } from "./event-stream";

const heartbeatTimers = new Map<string, { turnId: string; timer: NodeJS.Timeout }>();

async function refreshHeartbeat(sessionId: string, turnId: string): Promise<void> {
  await getRuntimeRedis().eval(refreshHeartbeatScript, 1, turnKey(sessionId), turnId, OWNER_INSTANCE_ID, String(Date.now()), String(TURN_TTL_SECONDS));
}

export function startHeartbeat(sessionId: string, turnId: string): void {
  stopHeartbeat(sessionId);
  const timer = setInterval(() => {
    void refreshHeartbeat(sessionId, turnId).catch(() => {});
  }, HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  heartbeatTimers.set(sessionId, { turnId, timer });
}

export function stopHeartbeat(sessionId: string, turnId?: string): void {
  const heartbeat = heartbeatTimers.get(sessionId);
  if (!heartbeat || (turnId && heartbeat.turnId !== turnId)) return;
  clearInterval(heartbeat.timer);
  heartbeatTimers.delete(sessionId);
}

export async function deleteTurnIfUnchanged(sessionId: string, serializedTurn: string): Promise<boolean> {
  const deleted = await getRuntimeRedis().eval(
    `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`,
    1,
    turnKey(sessionId),
    serializedTurn
  );
  return Number(deleted) === 1;
}

export async function reapDeadTurn(sessionId: string, turn: TurnInfo): Promise<boolean> {
  const heartbeatAt = turn.heartbeatAt ?? turn.startedAt;
  if (Date.now() - heartbeatAt <= HEARTBEAT_STALE_MS) return false;
  // The terminal Lua script already performs the authoritative turn CAS. A
  // separate reap lock creates an ambiguous "someone else may be reaping"
  // state that can leak a stale turn into reconnect responses.
  return enqueueTurnCompletion(
    sessionId,
    turn,
    {
      terminal: true,
      code: "OWNER_LOST",
      message: "Build owner lost; please retry.",
      restorable: true,
      error: "build owner lost; please retry",
      __turnEnd: true,
      turnId: turn.turnId,
    },
    serializeTurn(turn)
  );
}
