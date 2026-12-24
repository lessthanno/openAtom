import { beforeEach, expect, it, vi } from "vitest";
import Redis from "ioredis-mock";
import { fillPreviewCover } from "@/modules/app/preview/fill-project-cover";
import { captureLiveCover } from "@/modules/app/capture-live-cover";
import { getActiveTurn } from "@/lib/session-events";
import { claimMissingCover } from "@/lib/project-cover";

const redis = new Redis();
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => redis }));
vi.mock("@/modules/app/capture-live-cover", () => ({ captureLiveCover: vi.fn() }));
vi.mock("@/lib/session-events", () => ({ getActiveTurn: vi.fn() }));
const findFirst = vi.fn();
const handle = {};
const run = () => fillPreviewCover({ prisma: { buildSession: { findFirst } } } as never, handle as never, "owner", "project", "live", "https://preview.test");
beforeEach(async () => {
  vi.resetAllMocks();
  await redis.flushall();
  findFirst.mockResolvedValue({ appSnapshots: [{ id: "snapshot" }] });
  vi.mocked(getActiveTurn).mockResolvedValue(null);
  vi.mocked(captureLiveCover).mockResolvedValue(null);
});

it("uses only the live handle and de-duplicates concurrent ready events", async () => {
  await Promise.all([run(), run(), run()]);
  expect(findFirst.mock.calls[0][0].where).toEqual({ id: "project", userId: "owner", runtimeSessionId: "live" });
  expect(captureLiveCover).toHaveBeenCalledTimes(1);
  expect(captureLiveCover).toHaveBeenCalledWith(handle, "https://preview.test", expect.any(Function));
  const [key] = await redis.keys("*");
  expect(await redis.ttl(key)).toBeGreaterThan(0);
  await redis.del(key);
  await run();
  expect(captureLiveCover).toHaveBeenCalledTimes(2);
});

it("skips missing, busy or already covered projects and absorbs optional failures", async () => {
  findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ appSnapshots: [] }).mockRejectedValueOnce(new Error("offline"));
  await run(); await run(); await run();
  vi.mocked(getActiveTurn).mockResolvedValueOnce({} as never);
  await run();
  vi.mocked(captureLiveCover).mockResolvedValueOnce(null);
  await run();
  expect(captureLiveCover).toHaveBeenCalledTimes(1);
  vi.mocked(captureLiveCover).mockClear();
  const [claim] = await redis.keys("*");
  await redis.del(claim);
  await redis.set(claim.replace(/:capture$/, ""), "existing");
  expect(await claimMissingCover("owner", "project", "snapshot")).toBe(true);
  await redis.flushall();
  findFirst.mockResolvedValueOnce({ appSnapshots: [{ id: "snapshot", cover: { snapshotId: "snapshot" } }] });
  await run();
  expect(captureLiveCover).not.toHaveBeenCalled();
});

it("never saves against a changed draft and never rejects on a closed sandbox", async () => {
  vi.mocked(captureLiveCover).mockResolvedValueOnce("discard");
  findFirst.mockResolvedValueOnce({ appSnapshots: [{ id: "old" }] });
  await run();
  expect(findFirst).toHaveBeenCalledTimes(2);
  vi.mocked(captureLiveCover).mockRejectedValueOnce(new Error("closed"));
  await expect(run()).resolves.toBeUndefined();
  expect((await redis.keys("*")).every(key => key.endsWith(":capture"))).toBe(true);
});
