import RedisMock from "ioredis-mock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BuildQuotaService, quotaDay } from "@/modules/quota/build-quota.service";

const redis = new RedisMock();
const service = () => new BuildQuotaService(redis as never);
const total = () => redis.get(`atoms:quota:${quotaDay(new Date())}:all`);

beforeEach(async () => {
  vi.stubEnv("STUDIO_GENERATION_LIMITS", "on");
  vi.stubEnv("LIMIT_DAILY_TURNS_GLOBAL", "10");
  vi.stubEnv("LIMIT_DAILY_TURNS_PER_VISITOR", "6");
  await redis.flushall();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("reclaims only unclaimed charges on restart and rejects a late worker", async () => {
  const q = service();
  const running = (await q.reserve("a"))!;
  running.commit();
  await running.started();
  const late = (await q.reserve("a"))!;
  late.commit();
  expect(await total()).toBe("2");
  for (const id of await redis.zrange("atoms:quota:running", 0, -1)) await redis.zadd("atoms:quota:running", 1, id);
  await Promise.all(Array.from({ length: 8 }, () => service().usage("b")));
  await expect(late.started()).rejects.toThrow("expired");
  await Promise.all([late.fail(), late.release(), running.release()]);
  expect((await service().usage("a"))?.usedToday).toBe(1);
  expect(await total()).toBe("1");
});

it("reconciles an orphaned reservation before the next admission, preserving other visitors", async () => {
  const old = (await service().reserve("a"))!;
  const [id] = await redis.zrange("atoms:quota:running", 0, -1);
  await redis.zadd("atoms:quota:running",1,id);
  const next = (await service().reserve("b"))!;
  await old.refund();
  expect((await service().usage("a"))?.usedToday).toBe(0);
  expect((await service().usage("b"))?.usedToday).toBe(1);
  expect(await total()).toBe("1");
  await next.refund();
});

it("reimburses the worker once on a lost claim reply and a subsequent failure", async () => {
  const res = (await service().reserve("a"))!;
  res.commit();
  const execute = redis.eval.bind(redis);
  vi.spyOn(redis,"eval").mockImplementationOnce(async (...args:Parameters<typeof execute>)=>{
    await execute(...args);
    throw new Error("lost");
  });
  await expect(res.started()).rejects.toThrow("lost");
  await Promise.all([res.fail(),res.fail(),res.release()]);
  expect(await total()).toBe("0");
});
