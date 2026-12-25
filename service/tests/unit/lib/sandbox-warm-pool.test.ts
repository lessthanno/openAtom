import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RedisMock from "ioredis-mock";
import { Sandbox } from "e2b";
import { prewarmForTurn, WARM_IDLE_MS, WARM_WAIT_MS } from "@/lib/sandbox-warm-pool";
import { STUDIO_SANDBOX_LEASE_MS } from "@/modules/app/studio-sandbox-lifetime";

vi.mock("e2b", () => ({ Sandbox: { create: vi.fn() } }));
const env = { E2B_TEMPLATE_ID: "test", E2B_API_KEY: "" };
const fake = { kill: vi.fn().mockResolvedValue(true), setTimeout: vi.fn().mockResolvedValue(undefined) };
const sandbox = fake as unknown as Sandbox;
const redis = new RedisMock();
const report = vi.fn();
const start = () => prewarmForTurn(env, report, redis);

beforeEach(async () => {
  await redis.flushall();
  vi.useFakeTimers();
  vi.mocked(Sandbox.create).mockResolvedValue(sandbox);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("one on-demand sandbox", () => {
  it("keeps one global slot even during creation and never refills after claim", async () => {
    expect(Sandbox.create).not.toHaveBeenCalled();
    let finish!: (sb: Sandbox) => void;
    vi.mocked(Sandbox.create).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const owner = start();
    const otherWorker = prewarmForTurn(env, report, redis.duplicate());
    await vi.advanceTimersByTimeAsync(0);
    expect(Sandbox.create).toHaveBeenCalledOnce();
    expect(await otherWorker.take()).toBeNull();
    const claim = owner.take();
    expect(await owner.take()).toBeNull();
    finish(sandbox);
    expect(await claim).toBe(sandbox);
    expect(fake.setTimeout).toHaveBeenCalledWith(STUDIO_SANDBOX_LEASE_MS, expect.anything());
    owner.dispose();
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS * 2);
    expect(fake.kill).not.toHaveBeenCalled();
    expect(Sandbox.create).toHaveBeenCalledOnce();
    expect(await redis.dbsize()).toBe(0);
  });

  it("can take a ready clean sandbox, then accepts a new independent demand", async () => {
    const first = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenCalledWith("ready");
    expect(await first.take()).toBe(sandbox);
    await vi.advanceTimersByTimeAsync(0);
    const next = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(Sandbox.create).toHaveBeenCalledTimes(2);
    next.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.kill).toHaveBeenCalledOnce();
  });

  it("expires an unclaimed sandbox and allows normal cold startup", async () => {
    const owner = start();
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS + 1);
    expect(fake.kill).toHaveBeenCalledOnce();
    expect(await owner.take()).toBeNull();
    expect(await redis.dbsize()).toBe(0);
    expect(Sandbox.create).toHaveBeenCalledOnce();
  });

  it.each(["stop", "timeout"])("reaps a late create after %s", async reason => {
    let finish!: (sb: Sandbox) => void;
    vi.mocked(Sandbox.create).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const owner = start();
    await vi.advanceTimersByTimeAsync(0);
    if (reason === "stop") owner.dispose();
    const claim = owner.take();
    await vi.advanceTimersByTimeAsync(WARM_WAIT_MS + 1);
    expect(await claim).toBeNull();
    expect(await redis.dbsize()).toBe(1);
    finish(sandbox);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.kill).toHaveBeenCalledOnce();
    expect(await redis.dbsize()).toBe(0);
  });

  it("does not allocate after a cancellation before lock acquisition", async () => {
    start().dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(Sandbox.create).not.toHaveBeenCalled();
    expect(await redis.dbsize()).toBe(0);
  });

  it("falls back when Redis or creation fails", async () => {
    vi.spyOn(redis, "set").mockRejectedValueOnce(new Error("offline"));
    expect(await start().take()).toBeNull();
    expect(Sandbox.create).not.toHaveBeenCalled();
    vi.mocked(Sandbox.create).mockRejectedValueOnce(new Error("unavailable"));
    expect(await start().take()).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(await start().take()).toBeNull();
    expect(Sandbox.create).toHaveBeenCalledOnce();
    expect(await redis.pttl("atoms:studio:prewarm")).toBeGreaterThan(135_000);
  });

  it("does not hand an expired sandbox to the build", async () => {
    fake.setTimeout.mockRejectedValueOnce(new Error("expired"));
    expect(await start().take()).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.kill).toHaveBeenCalledOnce();
  });
});
