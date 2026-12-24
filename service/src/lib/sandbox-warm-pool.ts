/**
 * Redis-backed E2B sandbox warm pool (MEDIUM-4 upgrade from in-process Sandbox[]).
 *
 * Why: the in-process Sandbox[] meant N workers × M machines each pre-heating
 * `targetSize` sandboxes independently — actual E2B quota burn = targetSize × N × M,
 * and a warm sandbox in worker A was never visible to worker B.
 *
 * Fix: store sandboxId strings in a Redis LIST. LPOP is atomic across workers so
 * only one worker ever claims a given slot. Reconnecting via Sandbox.connect(id)
 * costs ~100ms (just re-establishes the gRPC transport) instead of 10-30s cold.
 * If reconnect fails (sandbox expired / died), we treat it as a miss and cold-create
 * — callers are never blocked.
 *
 * Scope (kept tiny on purpose per [[feedback_lightweight_first]]):
 *   - Redis LIST key `sandbox:warm-pool`, value = sandboxId strings
 *   - configurable target size, default 5
 *   - acquire() reconnects a pooled id if available, otherwise cold-creates
 *   - every acquire triggers fire-and-forget replenish
 *   - prewarm() called once at service start
 *   - hits/misses remain per-process counters (OpenObserve aggregates across workers)
 *   - `poolSize` is a local in-process estimate used to guard replenish (avoids
 *     async llen calls in the hot replenish loop); warmPoolMetricsAsync() returns
 *     the true Redis LLEN for dashboards
 *
 * Explicitly NOT covered (same as before):
 *   - sandbox health checks / TTL eviction inside the pool
 *   - per-region pre-warming
 *   - GC of pooled sandboxes on process exit
 *   - back-pressure when E2B quota is saturated
 */
import { Logger } from "@nestjs/common";
import { Sandbox } from "e2b";
import type Redis from "ioredis";

import { STUDIO_SANDBOX_LEASE_MS } from "@/modules/app/studio-sandbox-lifetime";

import { getRuntimeRedis } from "./runtime-redis";

const log = new Logger("WarmPool");

export const WARM_POOL_REDIS_KEY = "sandbox:warm-pool";
const SANDBOX_TIMEOUT_MS = STUDIO_SANDBOX_LEASE_MS;

// How often (ms) to push pool metrics to the log (→ OpenObserve via pino transport)
const METRICS_INTERVAL_MS = 30_000;

export interface WarmPoolConfig {
  templateId: string;
  apiKey: string;
  /** envs baked into every pooled sandbox; cold callers may override per-acquire */
  envs?: Record<string, string>;
  /** target pool size, default 5 */
  targetSize?: number;
}

/**
 * Minimal factory abstraction so tests can swap in a fake without standing
 * up the real E2B HTTP client.
 */
export type SandboxFactory = (
  templateId: string,
  opts: {
    apiKey: string;
    timeoutMs: number;
    requestTimeoutMs: number;
    envs?: Record<string, string>;
  }
) => Promise<Sandbox>;

/**
 * Reconnect factory — accepts a sandboxId and returns a live Sandbox or throws.
 * Separated so tests can inject a fake without touching the create path.
 */
export type SandboxConnectFactory = (sandboxId: string, opts: { apiKey?: string }) => Promise<Sandbox>;

interface WarmPoolState {
  config: WarmPoolConfig;
  factory: SandboxFactory;
  connectFactory: SandboxConnectFactory;
  redis: Redis;
  /**
   * Local in-process estimate of how many ids are in the Redis LIST for this
   * worker. Used synchronously in the replenish guard so we don't need to await
   * llen on every loop iteration. May temporarily lag the true Redis count when
   * another worker pops ids, but that only causes a brief under-replenish — the
   * next acquire will trigger another replenish cycle and correct it.
   */
  poolSize: number;
  /** in-flight creations counted toward the target so we don't over-shoot */
  inflight: number;
  /** per-process counters — OpenObserve aggregates across workers */
  hits: number;
  misses: number;
  metricsTimer: ReturnType<typeof setInterval> | null;
}

let state: WarmPoolState | null = null;

function defaultFactory(
  templateId: string,
  opts: {
    apiKey: string;
    timeoutMs: number;
    requestTimeoutMs: number;
    envs?: Record<string, string>;
  }
): Promise<Sandbox> {
  return Sandbox.create(templateId, opts);
}

function defaultConnectFactory(sandboxId: string, opts: { apiKey?: string }): Promise<Sandbox> {
  return Sandbox.connect(sandboxId, { apiKey: opts.apiKey });
}

/**
 * Initialise the pool — safe to call multiple times; subsequent calls are
 * ignored so multi-module bootstrap can't accidentally double-wire.
 *
 * `factory` / `connectFactory` / `redis` are injectable for tests.
 * Production uses Sandbox.create / Sandbox.connect / getRuntimeRedis().
 */
export function initWarmPool(
  config: WarmPoolConfig,
  factory: SandboxFactory = defaultFactory,
  connectFactory: SandboxConnectFactory = defaultConnectFactory,
  redis: Redis = getRuntimeRedis()
): void {
  if (state) return;

  const resolved: WarmPoolState = {
    config: { targetSize: 5, ...config },
    factory,
    connectFactory,
    redis,
    poolSize: 0,
    inflight: 0,
    hits: 0,
    misses: 0,
    metricsTimer: null,
  };

  // Periodic metric push so OpenObserve can graph pool health per worker.
  resolved.metricsTimer = setInterval(() => {
    void redis.llen(WARM_POOL_REDIS_KEY).then((size) => {
      log.log({
        event: "warm_pool_metrics",
        size,
        inflight: resolved.inflight,
        target: resolved.config.targetSize ?? 5,
        hits: resolved.hits,
        misses: resolved.misses,
      });
    });
  }, METRICS_INTERVAL_MS);
  // Don't hold the event loop open just for metrics.
  resolved.metricsTimer.unref?.();

  state = resolved;
}

/**
 * For tests only — drop pool state so each suite starts clean.
 * Also flushes the Redis key so ioredis-mock shared-store tests start empty.
 */
export async function _resetWarmPool(): Promise<void> {
  if (state) {
    if (state.metricsTimer) clearInterval(state.metricsTimer);
    try {
      await state.redis.del(WARM_POOL_REDIS_KEY);
    } catch {
      // best-effort
    }
    state = null;
  }
}

function ensureReady(): WarmPoolState {
  if (!state) throw new Error("sandbox warm-pool not initialised — call initWarmPool() first");
  return state;
}

async function createOne(s: WarmPoolState): Promise<Sandbox> {
  return s.factory(s.config.templateId, {
    apiKey: s.config.apiKey,
    timeoutMs: SANDBOX_TIMEOUT_MS,
    requestTimeoutMs: SANDBOX_TIMEOUT_MS,
    ...(s.config.envs ? { envs: s.config.envs } : {}),
  });
}

/**
 * Top up the Redis LIST toward target size. Fire-and-forget — never throws to
 * the caller. Errors are logged so the pool never wedges the hot path.
 *
 * Uses `poolSize` (local in-process counter) as the synchronous guard to avoid
 * async llen in the while loop. poolSize is incremented before each create
 * and decremented if the create fails, so concurrent replenish calls don't
 * over-shoot the target.
 */
export function replenishPool(): void {
  const s = state;
  if (!s) return;
  const target = s.config.targetSize ?? 5;
  while (s.poolSize + s.inflight < target) {
    s.inflight++;
    createOne(s)
      .then(async (sb) => {
        if (state !== s) return; // reset between start+finish (test teardown)
        await s.redis.rpush(WARM_POOL_REDIS_KEY, sb.sandboxId);
        if (state === s) s.poolSize++;
      })
      .catch((err: unknown) => {
        log.warn(`[warm-pool] replenish failed: ${(err as Error)?.message ?? String(err)}`);
      })
      .finally(() => {
        if (state === s) s.inflight--;
      });
  }
}

/**
 * Prewarm to target size and *await* until either every slot is filled
 * or `timeoutMs` elapses. Returns the actual number of warm sandboxes
 * available — callers (main.ts) typically log this and proceed.
 */
export async function prewarmPool(timeoutMs = 60_000): Promise<number> {
  const s = ensureReady();
  const target = s.config.targetSize ?? 5;
  const persistedSize = await s.redis.llen(WARM_POOL_REDIS_KEY);
  if (persistedSize > target) {
    // A restarted worker starts with a local estimate of zero even though the
    // shared Redis list may already be full. Bound the persisted list before
    // replenishing, otherwise every restart appends another `target` real E2B
    // sandboxes (the local symptom was 298 entries for a target of 5).
    await s.redis.ltrim(WARM_POOL_REDIS_KEY, -target, -1);
    log.warn({
      event: "warm_pool_trimmed",
      previousSize: persistedSize,
      target,
    });
  }
  s.poolSize = Math.min(persistedSize, target);
  replenishPool();
  const deadline = Date.now() + timeoutMs;
  while (s.poolSize < target && Date.now() < deadline) {
    if (s.inflight === 0) break; // no more in-flight, can't grow further
    await new Promise((r) => setTimeout(r, 100));
  }
  return s.redis.llen(WARM_POOL_REDIS_KEY);
}

/**
 * LPOP a warm sandboxId from Redis (atomic — only one worker claims it).
 * Reconnects to the live sandbox via Sandbox.connect(id).
 * If reconnect fails (sandbox expired/died) → treat as miss, cold-create.
 * Always resolves with a sandbox — never blocks the caller on an empty pool.
 * Triggers async replenish on every acquire.
 *
 * Return signature is intentionally identical to the previous in-process version
 * so app-runtime.ts requires no changes.
 */
export async function acquireSandbox(): Promise<{
  sandbox: Sandbox;
  warm: boolean;
}> {
  const s = ensureReady();

  // Attempt to pop up to a handful of ids in case some have expired.
  // We don't loop unboundedly — after MAX_RECONNECT_ATTEMPTS we cold-create.
  const MAX_RECONNECT_ATTEMPTS = 3;
  for (let attempt = 0; attempt < MAX_RECONNECT_ATTEMPTS; attempt++) {
    let id: string | null;
    try {
      id = await s.redis.lpop(WARM_POOL_REDIS_KEY);
    } catch {
      // Redis unavailable — fall through to cold create.
      break;
    }
    if (!id) break; // pool is empty

    // Keep local counter in sync.
    if (s.poolSize > 0) s.poolSize--;

    try {
      const sandbox = await s.connectFactory(id, { apiKey: s.config.apiKey });
      if (typeof sandbox.setTimeout === "function") {
        await sandbox.setTimeout(STUDIO_SANDBOX_LEASE_MS).catch(() => undefined);
      }
      s.hits++;
      replenishPool();
      return { sandbox, warm: true };
    } catch (err: unknown) {
      // Sandbox expired or unreachable — discard id and try the next one.
      log.warn(`[warm-pool] reconnect failed for ${id}, trying next id: ${(err as Error)?.message ?? String(err)}`);
    }
  }

  // Miss path — cold create; still kick off replenish so pool recovers.
  s.misses++;
  replenishPool();
  const sandbox = await createOne(s);
  return { sandbox, warm: false };
}

export interface WarmPoolMetrics {
  size: number;
  inflight: number;
  target: number;
  hits: number;
  misses: number;
}

/**
 * Synchronous snapshot using local poolSize estimate. Accurate within this
 * worker's view; use warmPoolMetricsAsync() for true cross-worker Redis count.
 */
export function warmPoolMetrics(): WarmPoolMetrics {
  const s = ensureReady();
  return {
    size: s.poolSize,
    inflight: s.inflight,
    target: s.config.targetSize ?? 5,
    hits: s.hits,
    misses: s.misses,
  };
}

/**
 * Async variant that fetches the true Redis LLEN — accurate across all workers.
 * Use this for dashboards / health endpoints.
 */
export async function warmPoolMetricsAsync(): Promise<WarmPoolMetrics> {
  const s = ensureReady();
  const size = await s.redis.llen(WARM_POOL_REDIS_KEY);
  return {
    size,
    inflight: s.inflight,
    target: s.config.targetSize ?? 5,
    hits: s.hits,
    misses: s.misses,
  };
}

export function isWarmPoolReady(): boolean {
  return state !== null;
}
