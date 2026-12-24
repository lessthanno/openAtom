import { beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  set: vi.fn(),
  eval: vi.fn(),
}));

vi.mock("@/lib/runtime-redis", () => ({
  getRuntimeRedis: () => redis,
}));

import { studioRestoreLockKey, withStudioRestoreMutex } from "@/modules/app/studio-restore-lock";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withStudioRestoreMutex", () => {
  it("uses a per-session Redis key", () => {
    expect(studioRestoreLockKey("sess_1")).toBe("atoms:app-runtime:restore:sess_1");
  });

  it("runs the callback once the lock is acquired and releases it", async () => {
    redis.set.mockResolvedValue("OK");
    redis.eval.mockResolvedValue(1);

    await expect(withStudioRestoreMutex("sess_1", async () => "restored")).resolves.toBe("restored");

    expect(redis.set).toHaveBeenCalledWith("atoms:app-runtime:restore:sess_1", expect.any(String), "PX", 120_000, "NX");
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it("serializes overlapping restores for the same session", async () => {
    let held = false;
    redis.set.mockImplementation(async () => {
      if (held) return null;
      held = true;
      return "OK";
    });
    redis.eval.mockImplementation(async () => {
      held = false;
      return 1;
    });

    const order: string[] = [];
    await Promise.all([
      withStudioRestoreMutex("sess_1", async () => {
        order.push("a-start");
        await new Promise((resolve) => setTimeout(resolve, 30));
        order.push("a-end");
      }),
      withStudioRestoreMutex("sess_1", async () => {
        order.push("b-start");
        order.push("b-end");
      }),
    ]);

    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });
});
