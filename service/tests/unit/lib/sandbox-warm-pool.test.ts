import { afterEach, describe, expect, it, vi } from "vitest";
// ioredis-mock is already in service/package.json devDependencies.
import RedisMock from "ioredis-mock";

import type { Sandbox } from "e2b";
import {
  WARM_POOL_REDIS_KEY,
  _resetWarmPool,
  acquireSandbox,
  initWarmPool,
  isWarmPoolReady,
  prewarmPool,
  warmPoolMetrics,
  warmPoolMetricsAsync,
  type SandboxConnectFactory,
  type SandboxFactory,
} from "@/lib/sandbox-warm-pool";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fakeSandbox(id: string): Sandbox {
  return { sandboxId: id } as unknown as Sandbox;
}

/** Factory that creates sandboxes; optional failure budget and delay. */
function makeFactory(opts?: { failFirstN?: number; delayMs?: number }): {
  factory: SandboxFactory;
} {
  let failures = opts?.failFirstN ?? 0;
  let calls = 0;
  const factory: SandboxFactory = async (templateId, factoryOpts) => {
    calls++;
    expect(templateId).toBe("tpl_test");
    expect(factoryOpts.apiKey).toBe("k_test");
    if (opts?.delayMs) {
      await new Promise((r) => setTimeout(r, opts.delayMs));
    }
    if (failures > 0) {
      failures--;
      throw new Error("simulated e2b 500");
    }
    return fakeSandbox(`sb_${calls}`);
  };
  return { factory };
}

/**
 * Connect factory that succeeds for any id unless it appears in `failIds`.
 */
function makeConnectFactory(failIds: string[] = []): SandboxConnectFactory {
  return async (sandboxId, _opts) => {
    if (failIds.includes(sandboxId)) {
      throw new Error(`simulated dead sandbox ${sandboxId}`);
    }
    return fakeSandbox(sandboxId);
  };
}

/** Drain the micro-task / Promise queue to let fire-and-forget replenish complete. */
async function flush(times = 20): Promise<void> {
  for (let i = 0; i < times; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

// Single shared mock instance. _resetWarmPool() flushes the key before state
// reset, so each test starts with a clean LIST.
const redis = new RedisMock();

afterEach(async () => {
  await _resetWarmPool();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("sandbox warm-pool (Redis-backed)", () => {
  it("prewarms to target size — ids appear in Redis LIST", async () => {
    const { factory } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 5 }, factory, connect, redis);

    const filled = await prewarmPool(5_000);

    expect(filled).toBe(5);
    const metrics = await warmPoolMetricsAsync();
    expect(metrics).toMatchObject({ size: 5, target: 5, inflight: 0 });
  });

  it("adopts and bounds a persisted Redis pool instead of overfilling it after restart", async () => {
    await redis.rpush(WARM_POOL_REDIS_KEY, "old_1", "old_2", "old_3", "old_4", "old_5", "old_6");
    const { factory } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 3 }, factory, connect, redis);

    const filled = await prewarmPool(5_000);

    expect(filled).toBe(3);
    expect(await redis.lrange(WARM_POOL_REDIS_KEY, 0, -1)).toEqual(["old_4", "old_5", "old_6"]);
    expect(warmPoolMetrics()).toMatchObject({ size: 3, target: 3, inflight: 0 });
  });

  it("LPOP reconnects to warm sandbox and records hit", async () => {
    const { factory } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 3 }, factory, connect, redis);
    await prewarmPool(5_000);

    const { sandbox, warm } = await acquireSandbox();

    expect(warm).toBe(true);
    expect(sandbox.sandboxId).toMatch(/^sb_\d+$/);
    expect(warmPoolMetrics().hits).toBe(1);
    expect(warmPoolMetrics().misses).toBe(0);
  });

  it("empty pool falls back to cold create and records miss", async () => {
    const { factory } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 2 }, factory, connect, redis);
    // No prewarm — first acquire MUST cold-create rather than block.

    const { warm } = await acquireSandbox();

    expect(warm).toBe(false);
    expect(warmPoolMetrics().misses).toBe(1);
    expect(warmPoolMetrics().hits).toBe(0);
  });

  it("reconnect failure is treated as miss; next available id is tried", async () => {
    // Pre-seed two ids; the first is dead, the second is live.
    await redis.rpush(WARM_POOL_REDIS_KEY, "dead_sb", "live_sb");
    const { factory } = makeFactory();
    const connect = makeConnectFactory(["dead_sb"]);
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 2 }, factory, connect, redis);

    const { sandbox, warm } = await acquireSandbox();

    expect(warm).toBe(true);
    expect(sandbox.sandboxId).toBe("live_sb");
    expect(warmPoolMetrics().hits).toBe(1);
    expect(warmPoolMetrics().misses).toBe(0);
  });

  it("all reconnects fail within MAX_RECONNECT_ATTEMPTS → cold create → warm:false", async () => {
    await redis.rpush(WARM_POOL_REDIS_KEY, "dead_1", "dead_2", "dead_3");
    const { factory } = makeFactory();
    const connect = makeConnectFactory(["dead_1", "dead_2", "dead_3"]);
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 3 }, factory, connect, redis);

    const { warm } = await acquireSandbox();

    expect(warm).toBe(false);
    expect(warmPoolMetrics().misses).toBe(1);
  });

  it("replenishes asynchronously after acquire so pool stays at target", async () => {
    const { factory } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 4 }, factory, connect, redis);
    await prewarmPool(5_000);
    expect(await redis.llen(WARM_POOL_REDIS_KEY)).toBe(4);

    await acquireSandbox(); // hit

    // let replenish settle
    await flush(30);
    const afterMetrics = await warmPoolMetricsAsync();
    expect(afterMetrics.size).toBe(4);
    expect(afterMetrics.inflight).toBe(0);
  });

  it("replenish swallows factory errors and recovers on next acquire", async () => {
    // First 2 creates fail.
    const { factory } = makeFactory({ failFirstN: 2 });
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 2 }, factory, connect, redis);

    await prewarmPool(2_000);
    await flush(40);
    expect(await redis.llen(WARM_POOL_REDIS_KEY)).toBe(0); // both creates rejected

    // Cold fallback; afterwards replenish re-fires with working factory.
    const { warm } = await acquireSandbox();
    expect(warm).toBe(false);
    await flush(40);
    expect(await redis.llen(WARM_POOL_REDIS_KEY)).toBe(2);
  });

  it("never over-shoots target while replenishing concurrently", async () => {
    const { factory } = makeFactory({ delayMs: 20 });
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 3 }, factory, connect, redis);

    await prewarmPool(5_000);
    expect(await redis.llen(WARM_POOL_REDIS_KEY)).toBe(3);

    const samples: number[] = [];
    const snap = () => {
      const m = warmPoolMetrics();
      samples.push(m.size + m.inflight);
    };

    snap();
    await acquireSandbox();
    snap();
    await acquireSandbox();
    snap();

    for (const s of samples) expect(s).toBeLessThanOrEqual(3);

    // Wait for in-flight creates to settle.
    await new Promise((r) => setTimeout(r, 200));
    expect(await redis.llen(WARM_POOL_REDIS_KEY)).toBe(3);
    expect(warmPoolMetrics().inflight).toBe(0);
  });

  it("init is idempotent — second call is a no-op", () => {
    const { factory: f1 } = makeFactory();
    const { factory: f2 } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 2 }, f1, connect, redis);
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 9 }, f2, connect, redis);

    expect(warmPoolMetrics().target).toBe(2);
  });

  it("_resetWarmPool leaves pool clean for next test", async () => {
    const { factory } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 2 }, factory, connect, redis);
    await prewarmPool(5_000);

    await _resetWarmPool();

    expect(isWarmPoolReady()).toBe(false);
    expect(() => warmPoolMetrics()).toThrow("not initialised");
    // Redis key should also be cleared.
    expect(await redis.llen(WARM_POOL_REDIS_KEY)).toBe(0);
  });

  it("warmPoolMetricsAsync returns live Redis LLEN", async () => {
    const { factory } = makeFactory();
    const connect = makeConnectFactory();
    initWarmPool({ templateId: "tpl_test", apiKey: "k_test", targetSize: 3 }, factory, connect, redis);
    await prewarmPool(5_000);

    const m = await warmPoolMetricsAsync();
    expect(m.size).toBe(3);
    expect(m.target).toBe(3);
  });
});
