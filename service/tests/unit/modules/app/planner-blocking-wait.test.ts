import { describe, expect, it, vi } from "vitest";

import { StudioTurnCancelledError, waitForPlannerListAnswer } from "@/modules/app/studio-turn-support";

type BlockingRedisStub = {
  blpop: ReturnType<typeof vi.fn>;
  brpop: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};

function blockingRedisStub(): BlockingRedisStub {
  return {
    blpop: vi.fn().mockResolvedValue(null),
    brpop: vi.fn().mockResolvedValue(null),
    disconnect: vi.fn(),
  };
}

describe("Planner blocking answer waits", () => {
  it("stops a builder-question BLPOP after the distributed cancellation flag is set", async () => {
    const redis = blockingRedisStub();
    const isCancellationRequested = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(
      waitForPlannerListAnswer({
        key: "builder:answer:s_1:q_1",
        direction: "left",
        timeoutSeconds: 30 * 60,
        isCancellationRequested,
        createBlockingRedis: () => redis,
      })
    ).rejects.toBeInstanceOf(StudioTurnCancelledError);

    expect(redis.blpop).toHaveBeenCalledWith("builder:answer:s_1:q_1", 1);
    expect(redis.brpop).not.toHaveBeenCalled();
    expect(isCancellationRequested).toHaveBeenCalledTimes(2);
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });

  it("stops a plan-decision BRPOP after the distributed cancellation flag is set", async () => {
    const redis = blockingRedisStub();
    const isCancellationRequested = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(
      waitForPlannerListAnswer({
        key: "decision:answer:build_1:d_1",
        direction: "right",
        timeoutSeconds: 300,
        isCancellationRequested,
        createBlockingRedis: () => redis,
      })
    ).rejects.toBeInstanceOf(StudioTurnCancelledError);

    expect(redis.brpop).toHaveBeenCalledWith("decision:answer:build_1:d_1", 1);
    expect(redis.blpop).not.toHaveBeenCalled();
    expect(isCancellationRequested).toHaveBeenCalledTimes(2);
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });
});

it("excludes multiple waits, including cancellation, but counts time spent drafting", async () => {
  const clock = { waitingMs: 0 };
  const redis = blockingRedisStub();
  const wait = () => waitForPlannerListAnswer({
    key: "turn", direction: "left", timeoutSeconds: 300, clock,
    isCancellationRequested: async () => false, createBlockingRedis: () => redis,
  });
  vi.useFakeTimers();
  try {
    const start = Date.now();
    redis.blpop.mockImplementationOnce(async () => { vi.advanceTimersByTime(120000); return ["turn", "answer"]; });
    await wait();
    vi.advanceTimersByTime(5000);
    redis.blpop.mockImplementationOnce(async () => { vi.advanceTimersByTime(7000); throw new StudioTurnCancelledError(); });
    await expect(wait()).rejects.toBeInstanceOf(StudioTurnCancelledError);
    expect(clock.waitingMs).toBe(127000);
    expect(Date.now() - start - clock.waitingMs).toBe(5000);
  } finally {
    vi.useRealTimers();
  }
});
