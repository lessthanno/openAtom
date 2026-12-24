import { acquireStudioRuntimeLease } from "./studio-runtime-lease";
import { getRuntimeRedis } from "@/lib/runtime-redis";

const LOCK_TTL_MS = 120_000;
const WAIT_MS = 30_000;
const RETRY_MS = 100;

/** Restores share the single runtime-lease coordinator. */
export function studioRestoreLockKey(sessionId: string): string {
  return `atoms:app-runtime:restore:${sessionId}`;
}

/** Redis mutex so Preview restore and turn-local recover cannot write the same sandbox concurrently. */
export async function withStudioRestoreMutex<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const redis = getRuntimeRedis();
  const key = studioRestoreLockKey(sessionId);
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const lease = await acquireStudioRuntimeLease(redis, key, { ttlMs: LOCK_TTL_MS, autoRenew: true });
    if (lease) {
      try {
        return await fn();
      } finally {
        await lease.release();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
  throw new Error("Studio restore mutex timed out");
}
