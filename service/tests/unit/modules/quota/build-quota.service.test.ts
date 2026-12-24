import RedisMock from "ioredis-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BuildQuotaService, quotaDay } from "@/modules/quota/build-quota.service";

async function quota(limits: Record<string, string>) {
  for (const [key, value] of Object.entries(limits)) vi.stubEnv(key, value);
  const redis = new RedisMock();
  await redis.flushall();
  return new BuildQuotaService(redis as never);
}

beforeEach(() => {
  vi.unstubAllEnvs();
});

describe("BuildQuotaService", () => {
  it("counts committed turns per visitor and refuses past the daily limit", async () => {
    const service = await quota({ LIMIT_DAILY_TURNS_PER_VISITOR: "1" });
    const first = await service.reserve("a");
    first.commit();
    await first.release();
    await expect(service.usage("a")).resolves.toEqual({ usedToday: 1, dailyLimit: 1, remainingToday: 0 });
    await expect(service.reserve("a")).rejects.toMatchObject({ status: 429, response: { code: "DAILY_LIMIT_REACHED" } });
    await expect(service.reserve("b")).resolves.toBeDefined();
  });

  it("refuses every visitor once the site limit is used", async () => {
    const service = await quota({ LIMIT_DAILY_TURNS_GLOBAL: "1" });
    await service.reserve("a");
    await expect(service.reserve("b")).rejects.toMatchObject({ response: { code: "SITE_DAILY_LIMIT_REACHED" } });
  });

  it("holds a slot while a build runs, without charging the refused request", async () => {
    const service = await quota({ LIMIT_CONCURRENT_BUILDS: "1" });
    const running = await service.reserve("a");
    await expect(service.reserve("b")).rejects.toMatchObject({ response: { code: "BUILD_QUEUE_FULL" } });
    await expect(service.usage("b")).resolves.toMatchObject({ usedToday: 0 });
    await running.release();
    await expect(service.reserve("b")).resolves.toBeDefined();
  });

  it("cannot be passed by parallel requests", async () => {
    const service = await quota({ LIMIT_DAILY_TURNS_PER_VISITOR: "2", LIMIT_CONCURRENT_BUILDS: "10" });
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => service.reserve("a")));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
  });

  it("gives the turn back exactly once when it never started", async () => {
    const service = await quota({});
    const reservation = await service.reserve("a");
    await reservation.refund();
    await reservation.refund();
    await reservation.release();
    await expect(service.usage("a")).resolves.toMatchObject({ usedToday: 0 });
  });

  it("resets at midnight Beijing time", () => {
    expect(quotaDay(new Date("2026-12-24T15:59:59Z"))).toBe("2026-12-24");
    expect(quotaDay(new Date("2026-12-24T16:00:00Z"))).toBe("2026-12-25");
  });
});
