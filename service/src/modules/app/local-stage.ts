import { getRuntimeRedis } from "@/lib/runtime-redis";
import { getRedisConnectionOptions } from "@/infra/redis/redis-connection";

// Watch-mode stdout can be ephemeral. Keep only bounded, local diagnostics,
// never payloads, API responses, generated source or raw exception text.
export async function localStage(sid: string, stage: string, ms: number) {
  if (process.env.NODE_ENV === "production" || process.env.NODE_ENV === "test") return;
  try {
    if (!["localhost", "127.0.0.1"].includes(getRedisConnectionOptions().host)) return;
    if (!/^[a-z0-9_-]{1,64}$/i.test(sid) || !/^[a-z-]{1,48}$/.test(stage)) return;
    const key = "studio:local-stages:" + sid;
    await getRuntimeRedis().multi()
      .rpush(key, JSON.stringify({ at: Date.now(), stage, ms }))
      .ltrim(key, -96, -1)
      .expire(key, 3600)
      .exec();
  } catch {
    // Optional telemetry must not affect completion.
  }
}
