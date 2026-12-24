import Redis from "ioredis-mock";
import { afterEach, describe, expect, it, vi } from "vitest";

import { acquireStudioRuntimeLease, replaceStudioRuntimeLease, studioRuntimeLeaseKey } from "@/modules/app/studio-runtime-lease";

const clients: Redis[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.flushall()));
});

function redisClient(): Redis {
  const client = new Redis();
  clients.push(client);
  return client;
}

describe("acquireStudioRuntimeLease", () => {
  it("uses one owner-bound key for Preview restore and build turns", () => {
    expect(studioRuntimeLeaseKey("user_1", "build_1")).toBe("atoms:app-runtime:user_1:build_1");
  });

  it("lets an accepted build atomically supersede a Preview restore lease", async () => {
    const redis = redisClient();
    const previewLease = await acquireStudioRuntimeLease(redis as never, studioRuntimeLeaseKey("user_1", "build_1"), {
      ttlMs: 120_000,
      tokenFactory: () => "preview:holder-a",
      autoRenew: false,
    });

    const buildClaim = await replaceStudioRuntimeLease(redis as never, studioRuntimeLeaseKey("user_1", "build_1"), {
      ttlMs: 120_000,
      tokenFactory: () => "build:turn-1",
      autoRenew: false,
    });

    expect(buildClaim.displacedToken).toBe("preview:holder-a");
    await expect(previewLease?.isCurrent()).resolves.toBe(false);
    await expect(buildClaim.lease.isCurrent()).resolves.toBe(true);
    await expect(previewLease?.release()).resolves.toBe(false);
    await expect(redis.get(studioRuntimeLeaseKey("user_1", "build_1"))).resolves.toBe("build:turn-1");
  });

  it("uses compare-and-delete so an expired holder cannot release a successor's lease", async () => {
    const redis = redisClient();
    const lease = await acquireStudioRuntimeLease(redis as never, "preview:build_1", {
      ttlMs: 120_000,
      tokenFactory: () => "holder-a",
      autoRenew: false,
    });
    expect(lease).not.toBeNull();

    await redis.set("preview:build_1", "holder-b");

    await expect(lease?.release()).resolves.toBe(false);
    await expect(redis.get("preview:build_1")).resolves.toBe("holder-b");
  });

  it("renews only while the caller still owns the token", async () => {
    const redis = redisClient();
    const lease = await acquireStudioRuntimeLease(redis as never, "preview:build_1", {
      ttlMs: 120_000,
      tokenFactory: () => "holder-a",
      autoRenew: false,
    });

    await expect(lease?.renew()).resolves.toBe(true);
    await redis.set("preview:build_1", "holder-b");
    await expect(lease?.renew()).resolves.toBe(false);
  });

  it("exposes a token fence so a stale restore cannot publish successor runtime state", async () => {
    const redis = redisClient();
    const lease = await acquireStudioRuntimeLease(redis as never, "preview:build_1", {
      ttlMs: 120_000,
      tokenFactory: () => "holder-a",
      autoRenew: false,
    });

    await expect(lease?.isCurrent()).resolves.toBe(true);
    await redis.set("preview:build_1", "holder-b");
    await expect(lease?.isCurrent()).resolves.toBe(false);
  });

  it("deletes the lease after a successful token-matched release", async () => {
    const redis = redisClient();
    const lease = await acquireStudioRuntimeLease(redis as never, "preview:build_1", {
      ttlMs: 120_000,
      tokenFactory: () => "holder-a",
      autoRenew: false,
    });

    await expect(lease?.release()).resolves.toBe(true);
    await expect(redis.get("preview:build_1")).resolves.toBeNull();
  });

  it("does not acquire when another restore already holds the lease", async () => {
    const redis = redisClient();
    await redis.set("preview:build_1", "holder-a");

    const lease = await acquireStudioRuntimeLease(redis as never, "preview:build_1", {
      ttlMs: 120_000,
      tokenFactory: vi.fn(() => "holder-b"),
      autoRenew: false,
    });

    expect(lease).toBeNull();
    await expect(redis.get("preview:build_1")).resolves.toBe("holder-a");
  });

  it("stops auto-renew when the owner abort signal fires", async () => {
    vi.useFakeTimers();
    const redis = redisClient();
    const controller = new AbortController();
    const lease = await acquireStudioRuntimeLease(redis as never, "preview:build_1", {
      ttlMs: 120_000,
      renewIntervalMs: 1_000,
      tokenFactory: () => "holder-a",
      signal: controller.signal,
    });
    controller.abort();
    const evalSpy = vi.spyOn(redis, "eval");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(evalSpy).not.toHaveBeenCalled();
    await lease?.release();
    vi.useRealTimers();
  });
});
