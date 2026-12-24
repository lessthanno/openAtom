import { beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  del: vi.fn(),
  eval: vi.fn(),
  hgetall: vi.fn(),
  zrem: vi.fn(),
}));
const terminalizeLog = vi.hoisted(() => vi.fn());

vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => redis }));
vi.mock("@/lib/session-events", () => ({ terminalizeLog }));

import { deleteSession, expireSession, getSession, incrementTurn, setPrebuildPassedIfCurrent } from "@/lib/e2b-sessions";

beforeEach(() => {
  vi.clearAllMocks();
  redis.hgetall.mockResolvedValue({
    sessionId: "runtime_1",
    sandboxId: "sandbox-a",
    previewUrl: "https://preview.example",
    workDir: "/home/user/app",
    state: "active",
    turnCount: "1",
    createdAt: "1",
    lastActiveAt: "1",
  });
  redis.del.mockResolvedValue(1);
  redis.eval.mockResolvedValue(1);
  redis.zrem.mockResolvedValue(1);
});

describe("deleteSession durable terminal ordering", () => {
  it("persists prebuild readiness only for the current sandbox lifecycle", async () => {
    await expect(setPrebuildPassedIfCurrent("runtime_1", "sandbox-a", true)).resolves.toBe(true);

    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("HSET", KEYS[1], "prebuildPassed", ARGV[2])'),
      1,
      "atoms:e2b:session:runtime_1",
      "sandbox-a",
      "1",
      expect.any(String),
      expect.any(String)
    );

    redis.eval.mockResolvedValueOnce(0);
    await expect(setPrebuildPassedIfCurrent("runtime_1", "sandbox-old", false)).resolves.toBe(false);
  });

  it("clears stale prebuild readiness after source changes", async () => {
    await expect(setPrebuildPassedIfCurrent("runtime_1", "sandbox-a", undefined)).resolves.toBe(true);

    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("HDEL", KEYS[1], "prebuildPassed")'),
      1,
      "atoms:e2b:session:runtime_1",
      "sandbox-a",
      "",
      expect.any(String),
      expect.any(String)
    );
  });

  it("does not increment a replacement runtime from a stale turn completion", async () => {
    redis.eval.mockResolvedValueOnce(-1);

    await expect(incrementTurn("runtime_1", "sandbox-old")).resolves.toBeNull();

    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("HINCRBY", KEYS[1], "turnCount", 1)'),
      1,
      "atoms:e2b:session:runtime_1",
      "sandbox-old",
      expect.any(String),
      expect.any(String)
    );
  });

  it("does not let a stale read overwrite a replacement lifecycle state", async () => {
    redis.hgetall
      .mockResolvedValueOnce({
        sessionId: "runtime_1",
        sandboxId: "sandbox-old",
        previewUrl: "https://old.example",
        workDir: "/home/user/app",
        state: "restoring",
        turnCount: "1",
        createdAt: "1",
        lastActiveAt: String(Date.now()),
      })
      .mockResolvedValueOnce({
        sessionId: "runtime_1",
        sandboxId: "sandbox-new",
        previewUrl: "https://new.example",
        workDir: "/home/user/app",
        state: "active",
        turnCount: "0",
        createdAt: "2",
        lastActiveAt: String(Date.now()),
      });
    redis.eval.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

    await expect(getSession("runtime_1")).resolves.toMatchObject({ sandboxId: "sandbox-new", state: "active" });

    expect(redis.eval).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("currentLifecycleId ~= ARGV[1]"),
      1,
      "atoms:e2b:session:runtime_1",
      "sandbox-old",
      expect.any(String),
      expect.any(String)
    );
  });
  it("refuses a stale lifecycle before emitting terminal events or deleting metadata", async () => {
    await expect(
      deleteSession("runtime_1", {
        expectedLifecycleId: "sandbox-old",
        terminalizeEvents: true,
        code: "SESSION_EXPIRED",
        reason: "Old runtime expired",
        restorable: true,
      })
    ).resolves.toEqual([]);

    expect(terminalizeLog).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("does not mark or terminate a replacement lifecycle from a stale expiry callback", async () => {
    redis.eval.mockResolvedValue(0);

    await expect(expireSession("runtime_1", "sandbox-old", "Old runtime expired")).resolves.toEqual({ expired: false, events: [] });

    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("currentLifecycleId ~= ARGV[1]"),
      2,
      "atoms:e2b:session:runtime_1",
      "atoms:session:runtime_1:turn",
      "sandbox-old",
      "",
      expect.any(String),
      expect.any(String)
    );
    expect(terminalizeLog).not.toHaveBeenCalled();
  });

  it("does not terminate a replacement lifecycle created after expiry was marked", async () => {
    redis.hgetall.mockResolvedValueOnce({
      sessionId: "runtime_1",
      sandboxId: "sandbox-new",
      previewUrl: "https://replacement.example",
      workDir: "/home/user/app",
      state: "active",
      turnCount: "0",
      createdAt: "2",
      lastActiveAt: "2",
    });

    await expect(expireSession("runtime_1", "sandbox-a", "Old runtime expired")).resolves.toEqual({ expired: false, events: [] });

    expect(terminalizeLog).not.toHaveBeenCalled();
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it("keeps session metadata when the terminal history cannot be persisted", async () => {
    terminalizeLog.mockRejectedValue(new Error("redis terminal unavailable"));

    await expect(
      deleteSession("runtime_1", {
        expectedLifecycleId: "sandbox-a",
        terminalizeEvents: true,
        code: "SESSION_EXPIRED",
        reason: "Runtime expired",
        restorable: true,
      })
    ).rejects.toThrow("redis terminal unavailable");

    expect(redis.del).not.toHaveBeenCalled();
    expect(redis.zrem).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("returns the persisted terminal sequence before deleting session metadata", async () => {
    const persisted = [
      { id: 1, data: { type: "turn_completed", terminalStatus: "failed", summary: "Runtime expired" } },
      { id: 2, data: { terminal: true, code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true } },
    ];
    terminalizeLog.mockResolvedValue(persisted);

    await expect(
      deleteSession("runtime_1", {
        expectedLifecycleId: "sandbox-a",
        terminalizeEvents: true,
        code: "SESSION_EXPIRED",
        reason: "Runtime expired",
        restorable: true,
      })
    ).resolves.toEqual(persisted);
    expect(terminalizeLog).toHaveBeenCalledWith("runtime_1", expect.objectContaining({ code: "SESSION_EXPIRED" }), {
      lifecycleId: "sandbox-a",
      lifecycleKey: "atoms:e2b:session:runtime_1",
    });
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("HGET", KEYS[1], "sandboxId")'),
      4,
      "atoms:e2b:session:runtime_1",
      "atoms:session:runtime_1:turn",
      "atoms:e2b:sessions",
      expect.any(String),
      "sandbox-a",
      "runtime_1",
      ""
    );
  });

  it("refuses idle expiry while a build owner still holds the generation", async () => {
    redis.eval.mockResolvedValueOnce(0);
    await expect(expireSession("runtime_1", "sandbox-a")).resolves.toEqual({ expired: false, events: [] });
    expect(terminalizeLog).not.toHaveBeenCalled();
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('ownerKind == "build"'),
      2,
      "atoms:e2b:session:runtime_1",
      "atoms:session:runtime_1:turn",
      "sandbox-a",
      "",
      expect.any(String),
      expect.any(String)
    );
  });
});
