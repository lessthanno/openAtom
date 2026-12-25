import { beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  del: vi.fn(),
  eval: vi.fn(),
  get: vi.fn(),
  publish: vi.fn(),
  set: vi.fn(),
  xrange: vi.fn(),
}));

const subscriber = vi.hoisted(() => ({
  on: vi.fn(),
  subscribe: vi.fn(),
  messageHandler: undefined as ((channel: string, message: string) => void) | undefined,
}));

vi.mock("@/lib/runtime-redis", () => ({
  getRuntimeRedis: () => redis,
  getRuntimeSubscriberRedis: () => subscriber,
}));

import {
  beginTurn,
  endTurn,
  getActiveTurn,
  getTurnStatusEnvelope,
  getLog,
  getCurrentTerminalEvent,
  isTurnCancellationRequested,
  persistTurnFileDiff,
  publishEvent,
  requestTurnCancellation,
  shouldSkipHistoricalReplayEvent,
  subscribe,
  terminalizeLog,
  type TurnEvent,
} from "@/lib/session-events";

function findFinalizeCall(turnId: string) {
  return redis.eval.mock.calls.find((call) => call[1] === 6 && call[11] === turnId);
}

const forcedScope = (sessionId: string, lifecycleId = "sandbox-a") => ({
  lifecycleId,
  lifecycleKey: `atoms:e2b:session:${sessionId}`,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(100_000);
  redis.eval.mockImplementation(async (_script: string, keyCount: number) => (keyCount === 1 ? 1 : 1));
  redis.publish.mockResolvedValue(1);
  redis.set.mockResolvedValue("OK");
  subscriber.subscribe.mockResolvedValue(undefined);
  subscriber.on.mockImplementation((_event: string, handler: (channel: string, message: string) => void) => {
    subscriber.messageHandler = handler;
  });
});

describe("getActiveTurn", () => {
  it("returns a turn while its owner heartbeat is fresh", async () => {
    const turn = {
      turnId: "t_fresh",
      active: true,
      startedAt: 60_000,
      ownerInstanceId: "worker-a",
      heartbeatAt: 80_001,
    };
    redis.get.mockResolvedValue(JSON.stringify(turn));

    await expect(getActiveTurn("s_fresh")).resolves.toEqual(turn);
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("atomically reaps a turn whose owner heartbeat is stale", async () => {
    redis.get
      .mockResolvedValueOnce(
        JSON.stringify({
          turnId: "t_stale",
          active: true,
          startedAt: 1_000,
          ownerInstanceId: "dead-worker",
          heartbeatAt: 60_000,
        })
      )
      .mockResolvedValue(null);

    await expect(getActiveTurn("s_stale")).resolves.toBeNull();
    const finalizeCall = findFinalizeCall("t_stale");
    expect(finalizeCall).toBeDefined();
    expect(finalizeCall?.[6]).toBe("atoms:session:s_stale:pub");
    expect(finalizeCall?.[13]).toEqual(expect.stringContaining('"turnId":"t_stale"'));
  });
});

describe("turn lifecycle generations", () => {
  it("atomically clears only the previous turn projection when a new turn begins", async () => {
    redis.eval.mockResolvedValue(1);

    await beginTurn("s_reused", 95_000);

    const beginCall = redis.eval.mock.calls.find((call) => call[1] === 2 && String(call[0]).includes('redis.call("SET", KEYS[1]'));
    expect(beginCall).toBeDefined();
    expect(beginCall?.[2]).toBe("atoms:session:s_reused:turn");
    expect(beginCall?.[3]).toBe("atoms:session:s_reused:turn-projection");
    expect(String(beginCall?.[0])).toContain('redis.call("DEL", KEYS[2])');
    expect(String(beginCall?.[0])).not.toContain("forced-terminal");
  });

  it("persists file projection only while the same turn is active", async () => {
    redis.eval.mockResolvedValue(1);
    const files = [{ path: "app/page.tsx", action: "Edited" as const, additions: 4, deletions: 1 }];

    await expect(persistTurnFileDiff("s_projection", "t_projection", files)).resolves.toBe(true);

    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("turn.turnId ~= ARGV[1]"),
      2,
      "atoms:session:s_projection:turn",
      "atoms:session:s_projection:turn-projection",
      "t_projection",
      JSON.stringify({ turnId: "t_projection", fileDiff: files, emptyFileDiff: false, authoritative: true, final: false }),
      expect.any(String),
      "0"
    );
  });

  it("persists an authoritative empty terminal projection that blocks later lower-quality updates", async () => {
    redis.eval.mockResolvedValue(1);

    await expect(persistTurnFileDiff("s_projection", "t_projection", [], { final: true })).resolves.toBe(true);

    const projectionCall = redis.eval.mock.calls.at(-1);
    expect(projectionCall?.[5]).toBe(JSON.stringify({ turnId: "t_projection", fileDiff: {}, emptyFileDiff: true, authoritative: true, final: true }));
    expect(projectionCall?.[7]).toBe("1");
    expect(String(projectionCall?.[0])).toContain("projection.final == true");
  });

  it("encodes an explicit empty completion diff without letting Redis Lua turn it into an object", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_empty", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));
    redis.eval.mockResolvedValue(1);

    await endTurn("s_empty", { turnId: "t_empty", status: "completed", summary: "No files changed.", fileDiff: [] });

    const finalizeCall = findFinalizeCall("t_empty");
    expect(finalizeCall).toBeDefined();
    expect(JSON.parse(String(finalizeCall?.[9]))).toEqual(expect.objectContaining({ fileDiff: { __atomsEmptyFileDiff: true }, summary: "No files changed." }));
    expect(String(finalizeCall?.[0])).toContain("projection.emptyFileDiff == true");
  });
});

describe("getTurnStatusEnvelope", () => {
  it("returns an atomic turn-scoped cancellation snapshot", async () => {
    const turn = {
      turnId: "t_current",
      active: true,
      startedAt: 90_000,
      ownerInstanceId: "worker-a",
      heartbeatAt: 99_000,
    };
    redis.get.mockResolvedValue(JSON.stringify(turn));
    redis.eval.mockResolvedValue([1, 1]);

    await expect(getTurnStatusEnvelope("s_turn")).resolves.toEqual({
      activeTurn: true,
      activeTurnId: "t_current",
      activeTurnStartedAt: 90_000,
      cancelling: true,
      cancellingTurnId: "t_current",
    });
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("turn.turnId ~= ARGV[1]"),
      2,
      expect.stringContaining(":s_turn:turn"),
      expect.stringContaining(":s_turn:turn-cancel:t_current"),
      "t_current"
    );
  });

  it("retries when the active turn changes instead of leaking stale cancellation", async () => {
    const firstTurn = JSON.stringify({ turnId: "t_old", active: true, startedAt: 80_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 });
    const secondTurn = JSON.stringify({ turnId: "t_new", active: true, startedAt: 95_000, ownerInstanceId: "worker-b", heartbeatAt: 99_000 });
    redis.get.mockResolvedValueOnce(firstTurn).mockResolvedValueOnce(secondTurn);
    redis.eval.mockResolvedValueOnce([0, 0]).mockResolvedValueOnce([1, 0]);

    await expect(getTurnStatusEnvelope("s_turn")).resolves.toEqual({
      activeTurn: true,
      activeTurnId: "t_new",
      activeTurnStartedAt: 95_000,
      cancelling: false,
      cancellingTurnId: null,
    });
  });
});

describe("event replay", () => {
  it("skips an old terminal boundary when a newer turn has events", () => {
    const oldTerminal = {
      id: 1,
      data: { terminal: true, code: "OWNER_LOST", message: "Owner lost", restorable: true },
    };
    const currentTerminal = { ...oldTerminal, id: 4 };
    const normalEvent = { id: 2, data: { type: "agent_enter", agentKey: "impl" } };

    expect(shouldSkipHistoricalReplayEvent(oldTerminal, 4)).toBe(true);
    expect(shouldSkipHistoricalReplayEvent(currentTerminal, 4)).toBe(false);
    expect(shouldSkipHistoricalReplayEvent(normalEvent, 4)).toBe(false);
  });

  it("keeps the terminal boundary for the replayed turn", () => {
    const sameTurnTerminal = {
      id: 3,
      data: { terminal: true, code: "OWNER_LOST", message: "Owner lost", restorable: true, turnId: "t_current" },
    };

    expect(shouldSkipHistoricalReplayEvent(sameTurnTerminal, 4, "t_current")).toBe(false);
  });

  it("drops ambiguous legacy replay frames while a newer turn is active", () => {
    const legacyToolFrame = {
      id: 2,
      data: { type: "tool_use", toolUse: { name: "Edit", summary: "app/page.tsx" } },
    };

    expect(shouldSkipHistoricalReplayEvent(legacyToolFrame, 4, "t_current")).toBe(true);
  });

  it("skips a terminal boundary owned by an older turn", () => {
    const oldTurnTerminal = {
      id: 3,
      data: { terminal: true, code: "OWNER_LOST", message: "Owner lost", restorable: true, turnId: "t_old" },
    };

    expect(shouldSkipHistoricalReplayEvent(oldTurnTerminal, 4, "t_current")).toBe(true);
  });

  it("follows the snapshotted turn across deferred replay without switching to a newer turn", async () => {
    let resolveReplay!: (entries: [string, string[]][]) => void;
    const replayEntries = new Promise<[string, string[]][]>((resolve) => {
      resolveReplay = resolve;
    });
    redis.get.mockImplementation(async (key: string) => {
      if (key.endsWith(":seq")) return "4";
      if (key.endsWith(":turn")) {
        return JSON.stringify({ turnId: "t_next", active: true, startedAt: 95_000, ownerInstanceId: "worker-c", heartbeatAt: 99_000 });
      }
      return null;
    });
    redis.xrange.mockReturnValue(replayEntries);
    const sent: Array<{ id: number; data: Record<string, unknown> }> = [];
    const unsubscribe = subscribe(
      "s_deferred_replay",
      0,
      {
        send: (event) => sent.push(event),
        end: vi.fn(),
      },
      { followedTurnId: "t_current" }
    );

    await vi.waitFor(() => expect(redis.xrange).toHaveBeenCalled());
    resolveReplay([
      ["1-0", ["id", "1", "data", JSON.stringify({ terminal: true, code: "OWNER_LOST", message: "Old turn ended", restorable: true, turnId: "t_old" })]],
      ["2-0", ["id", "2", "data", JSON.stringify({ type: "agent_enter", agentKey: "impl", turnId: "t_current" })]],
      [
        "3-0",
        ["id", "3", "data", JSON.stringify({ terminal: true, code: "OWNER_LOST", message: "Current turn ended", restorable: true, turnId: "t_current" })],
      ],
      ["4-0", ["id", "4", "data", JSON.stringify({ type: "turn_cleanup", turnId: "t_current" })]],
      ["5-0", ["id", "5", "data", JSON.stringify({ type: "agent_enter", agentKey: "impl", turnId: "t_next" })]],
      ["6-0", ["id", "6", "data", JSON.stringify({ terminal: true, code: "OWNER_LOST", message: "Next turn ended", restorable: true, turnId: "t_next" })]],
    ]);

    await vi.waitFor(() => expect(sent.map((event) => event.id)).toEqual([2, 3, 4]));
    unsubscribe();
  });

  it("buffers live pubsub frames until replay has flushed in event-id order", async () => {
    let resolveReplay!: (entries: [string, string[]][]) => void;
    redis.get.mockResolvedValue("3");
    redis.xrange.mockReturnValue(
      new Promise<[string, string[]][]>((resolve) => {
        resolveReplay = resolve;
      })
    );
    const sent: TurnEvent[] = [];
    const unsubscribe = subscribe("s_ordered_replay", 0, { send: (event) => sent.push(event), end: vi.fn() }, { followedTurnId: "t_current" });

    await vi.waitFor(() => expect(redis.xrange).toHaveBeenCalled());
    subscriber.messageHandler?.("atoms:session:s_ordered_replay:pub", JSON.stringify({ id: 3, data: { type: "tool_output", turnId: "t_current" } }));
    resolveReplay([
      ["1-0", ["id", "1", "data", JSON.stringify({ type: "agent_enter", turnId: "t_current" })]],
      ["2-0", ["id", "2", "data", JSON.stringify({ type: "tool_use", turnId: "t_current" })]],
    ]);

    await vi.waitFor(() => expect(sent.map((event) => event.id)).toEqual([1, 2, 3]));
    unsubscribe();
  });

  it("defers terminal end until replay, summary, and files have flushed exactly once", async () => {
    let resolveReplay!: (entries: [string, string[]][]) => void;
    redis.get.mockImplementation(async (key: string) => {
      if (key.endsWith(":seq")) return "7";
      if (key.endsWith(":turn")) {
        return JSON.stringify({ turnId: "t_replay_end", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 });
      }
      return null;
    });
    redis.xrange.mockReturnValue(
      new Promise<[string, string[]][]>((resolve) => {
        resolveReplay = resolve;
      })
    );
    const order: string[] = [];
    const sent: TurnEvent[] = [];
    const ended = vi.fn(() => order.push("end"));
    const unsubscribe = subscribe(
      "s_replay_terminal",
      0,
      {
        send: (event) => {
          sent.push(event);
          order.push(`send:${event.id}`);
        },
        end: ended,
      },
      { followedTurnId: "t_replay_end", followedLifecycleId: "sandbox-a" }
    );
    await vi.waitFor(() => expect(redis.xrange).toHaveBeenCalled());

    const completion = {
      type: "turn_completed",
      __turnEnd: true,
      sessionTerminalFollows: true,
      terminalStatus: "failed",
      summary: "Runtime expired after editing one file.",
      fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 2, deletions: 1 }],
      turnId: "t_replay_end",
    };
    const terminal = { terminal: true, code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true, turnId: "t_replay_end" };
    redis.eval.mockImplementation(async (script: string, keyCount: number) => {
      if (keyCount === 7 && script.includes("forcedResult")) {
        return ["WRITTEN", "6", JSON.stringify(completion), "7", JSON.stringify(terminal)];
      }
      return 1;
    });

    await terminalizeLog("s_replay_terminal", { code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true }, forcedScope("s_replay_terminal"));
    expect(sent).toEqual([]);
    expect(ended).not.toHaveBeenCalled();

    resolveReplay([
      ["5-0", ["id", "5", "data", JSON.stringify({ type: "tool_result", turnId: "t_replay_end" })]],
      ["6-0", ["id", "6", "data", JSON.stringify(completion)]],
      ["7-0", ["id", "7", "data", JSON.stringify(terminal)]],
    ]);

    await vi.waitFor(() => expect(order).toEqual(["send:5", "send:6", "send:7", "end"]));
    expect(sent[1]?.data).toEqual(expect.objectContaining({ summary: expect.any(String), fileDiff: [expect.objectContaining({ path: "app/page.tsx" })] }));
    subscriber.messageHandler?.("atoms:session:s_replay_terminal:pub", JSON.stringify({ id: 8, data: { type: "tool_result", turnId: "t_replay_end" } }));
    expect(order).toEqual(["send:5", "send:6", "send:7", "end"]);
    expect(ended).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("treats a terminal event as current only when it is the latest event", () => {
    const oldTerminal = {
      id: 1,
      data: { terminal: true, code: "OWNER_LOST", message: "Owner lost", restorable: true },
    };
    const newerEvent = { id: 2, data: { type: "agent_enter", agentKey: "impl" } };

    expect(getCurrentTerminalEvent([oldTerminal])).toEqual(oldTerminal);
    expect(getCurrentTerminalEvent([oldTerminal, newerEvent])).toBeNull();
  });

  it("atomically snapshots event history, sequence, and the newer active turn", async () => {
    const currentTurn = JSON.stringify({ turnId: "t_new", active: true, startedAt: 90_000, ownerInstanceId: "worker-b", heartbeatAt: 99_000 });
    redis.eval.mockResolvedValue([
      "1",
      currentTurn,
      [["1-0", ["id", "1", "data", JSON.stringify({ terminal: true, code: "OWNER_LOST", message: "Previous turn ended", restorable: true })]]],
    ]);

    await expect(getLog("s_turn")).resolves.toEqual(
      expect.objectContaining({
        currentSeq: 1,
        currentTurn: expect.objectContaining({ turnId: "t_new" }),
        terminalEvent: null,
      })
    );
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringMatching(/GET[\s\S]*XRANGE[\s\S]*GET/),
      3,
      expect.stringContaining(":s_turn:seq"),
      expect.stringContaining(":s_turn:events"),
      expect.stringContaining(":s_turn:turn")
    );
    expect(redis.xrange).not.toHaveBeenCalled();
  });

  it("re-reads after every stale owner reap until the terminal snapshot is authoritative", async () => {
    const firstStaleTurn = JSON.stringify({ turnId: "t_stale_1", active: true, startedAt: 1_000, ownerInstanceId: "dead-a", heartbeatAt: 50_000 });
    const secondStaleTurn = JSON.stringify({ turnId: "t_stale_2", active: true, startedAt: 2_000, ownerInstanceId: "dead-b", heartbeatAt: 50_000 });
    const terminalEntry: [string, string[]] = [
      "2-0",
      ["id", "2", "data", JSON.stringify({ terminal: true, code: "OWNER_LOST", message: "Owner lost", restorable: true, turnId: "t_stale_2" })],
    ];
    let snapshots = 0;
    redis.eval.mockImplementation(async (_script: string, keyCount: number) => {
      if (keyCount === 3) {
        snapshots += 1;
        if (snapshots === 1) return ["0", firstStaleTurn, []];
        if (snapshots === 2) return ["1", secondStaleTurn, []];
        return ["2", "", [terminalEntry]];
      }
      return 1;
    });

    await expect(getLog("s_reap_churn")).resolves.toEqual(
      expect.objectContaining({
        currentSeq: 2,
        currentTurn: null,
        terminalEvent: expect.objectContaining({ id: 2 }),
      })
    );
    expect(snapshots).toBe(3);
  });

  it("re-reads a stale snapshot when another worker already changed the turn", async () => {
    const staleTurn = JSON.stringify({ turnId: "t_stale", active: true, startedAt: 1_000, ownerInstanceId: "dead-a", heartbeatAt: 50_000 });
    const currentTurn = JSON.stringify({ turnId: "t_current", active: true, startedAt: 95_000, ownerInstanceId: "worker-b", heartbeatAt: 99_000 });
    let snapshots = 0;
    redis.eval.mockImplementation(async (_script: string, keyCount: number) => {
      if (keyCount === 3) {
        snapshots += 1;
        return snapshots === 1 ? ["0", staleTurn, []] : ["1", currentTurn, []];
      }
      if (keyCount === 6) return 0;
      return 1;
    });

    await expect(getLog("s_changed_owner")).resolves.toEqual(
      expect.objectContaining({ currentSeq: 1, currentTurn: expect.objectContaining({ turnId: "t_current" }) })
    );
    expect(snapshots).toBe(2);
  });
});

describe("turn boundaries", () => {
  it("atomically terminalizes a forcibly closed E2B session", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_force", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));
    redis.eval.mockImplementation(async (script: string, keyCount: number) => {
      if (keyCount === 7 && script.includes("forcedResult")) {
        const completion = {
          type: "turn_completed",
          __turnEnd: true,
          terminalStatus: "failed",
          summary: "Runtime expired. The full activity history and saved work are preserved.",
          turnId: "t_force",
        };
        const terminal = { terminal: true, code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true, turnId: "t_force" };
        return ["WRITTEN", "6", JSON.stringify(completion), "7", JSON.stringify(terminal)];
      }
      return 1;
    });

    const events = await terminalizeLog("s_force", { code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true }, forcedScope("s_force"));

    const forcedCall = redis.eval.mock.calls.find((call) => call[1] === 7 && String(call[0]).includes("forcedResult"));
    expect(forcedCall).toBeDefined();
    expect(String(forcedCall?.[0])).toContain('redis.call("XADD"');
    expect(String(forcedCall?.[0])).toContain('redis.call("DEL", KEYS[3], KEYS[7])');
    expect(String(forcedCall?.[0])).toContain('redis.call("PUBLISH"');
    expect(String(forcedCall?.[0])).toContain("sessionTerminalFollows = true");
    expect(String(forcedCall?.[0])).toContain('redis.call("GET", KEYS[7])');
    expect(String(forcedCall?.[0])).toContain("projection.fileDiff ~= nil");
    expect(String(forcedCall?.[0])).not.toContain("XREVRANGE");
    expect(forcedCall?.[7]).toBe("atoms:e2b:session:s_force");
    expect(forcedCall?.[13]).toBe("sandbox-a");
    expect(forcedCall?.[14]).toBe("t_force");
    expect(String(forcedCall?.[0]).indexOf('redis.call("XADD"')).toBeLessThan(String(forcedCall?.[0]).indexOf('redis.call("DEL", KEYS[3], KEYS[7])'));
    expect(redis.del).not.toHaveBeenCalledWith(expect.stringContaining(":s_force:turn"));
    expect(events.map((event) => event.id)).toEqual([6, 7]);
    expect(events[0]?.data).toEqual(expect.objectContaining({ type: "turn_completed", terminalStatus: "failed", turnId: "t_force" }));
  });

  it("normalizes the empty-file sentinel on forced terminal replay", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_force_empty", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));
    redis.eval.mockImplementation(async (script: string, keyCount: number) => {
      if (keyCount === 7 && script.includes("forcedResult")) {
        const completion = {
          type: "turn_completed",
          __turnEnd: true,
          terminalStatus: "failed",
          summary: "Runtime expired without file changes.",
          fileDiff: { __atomsEmptyFileDiff: true },
          turnId: "t_force_empty",
        };
        const terminal = {
          terminal: true,
          code: "SESSION_EXPIRED",
          message: "Runtime expired",
          restorable: true,
          fileDiff: { __atomsEmptyFileDiff: true },
          turnId: "t_force_empty",
        };
        return ["WRITTEN", "6", JSON.stringify(completion), "7", JSON.stringify(terminal)];
      }
      return 1;
    });

    const events = await terminalizeLog(
      "s_force_empty",
      { code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true },
      forcedScope("s_force_empty")
    );

    expect(events).toHaveLength(2);
    expect(events[0]?.data.fileDiff).toEqual([]);
    expect(events[1]?.data.fileDiff).toEqual([]);
  });

  it("delivers the live forced summary and session terminal before ending the subscriber", async () => {
    redis.get
      .mockResolvedValueOnce("0")
      .mockResolvedValue(JSON.stringify({ turnId: "t_force", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));
    redis.xrange.mockResolvedValue([]);
    const sent: TurnEvent[] = [];
    const ended = vi.fn();
    const unsubscribe = subscribe(
      "s_force_live",
      0,
      { send: (event) => sent.push(event), end: ended },
      { followedTurnId: "t_force", followedLifecycleId: "sandbox-a" }
    );
    await vi.waitFor(() => expect(redis.xrange).toHaveBeenCalled());
    await Promise.resolve();

    redis.eval.mockImplementation(async (script: string, keyCount: number) => {
      if (keyCount === 7 && script.includes("forcedResult")) {
        const completion = {
          type: "turn_completed",
          __turnEnd: true,
          sessionTerminalFollows: true,
          terminalStatus: "failed",
          summary: "Runtime expired after editing one file.",
          fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 2, deletions: 1 }],
          turnId: "t_force",
        };
        const terminal = { terminal: true, code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true, turnId: "t_force" };
        return ["WRITTEN", "6", JSON.stringify(completion), "7", JSON.stringify(terminal)];
      }
      return 1;
    });

    await terminalizeLog("s_force_live", { code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true }, forcedScope("s_force_live"));

    await vi.waitFor(() => expect(sent.map((event) => event.id)).toEqual([6, 7]));
    expect(sent[0]?.data).toEqual(expect.objectContaining({ sessionTerminalFollows: true, fileDiff: [expect.objectContaining({ path: "app/page.tsx" })] }));
    expect(sent[1]?.data).toEqual(expect.objectContaining({ terminal: true }));
    expect(ended).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("does not fan out an old lifecycle terminal to a replacement stream with no active turn", async () => {
    redis.get.mockResolvedValue(null);
    redis.xrange.mockResolvedValue([]);
    const sent: TurnEvent[] = [];
    const ended = vi.fn();
    const unsubscribe = subscribe(
      "s_lifecycle_stream",
      0,
      { send: (event) => sent.push(event), end: ended },
      { followedTurnId: null, followedLifecycleId: "sandbox-new" }
    );
    await vi.waitFor(() => expect(redis.xrange).toHaveBeenCalled());

    redis.eval.mockImplementation(async (script: string, keyCount: number) => {
      if (keyCount === 7 && script.includes("forcedResult")) {
        const terminal = {
          terminal: true,
          code: "SESSION_EXPIRED",
          message: "Old runtime expired",
          restorable: true,
          lifecycleId: "sandbox-old",
        };
        return ["WRITTEN", "0", "", "1", JSON.stringify(terminal)];
      }
      return 1;
    });

    await terminalizeLog(
      "s_lifecycle_stream",
      { code: "SESSION_EXPIRED", message: "Old runtime expired", restorable: true },
      forcedScope("s_lifecycle_stream", "sandbox-old")
    );

    expect(sent).toEqual([]);
    expect(ended).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("retries a forced terminal write before surfacing a durable failure", async () => {
    let attempts = 0;
    redis.eval.mockImplementation(async (script: string, keyCount: number) => {
      if (keyCount !== 7 || !script.includes("forcedResult")) return 1;
      attempts += 1;
      if (attempts < 3) throw new Error("redis unavailable");
      const terminal = { terminal: true, code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true };
      return ["WRITTEN", "0", "", "1", JSON.stringify(terminal)];
    });

    await expect(
      terminalizeLog("s_force_retry", { code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true }, forcedScope("s_force_retry"))
    ).resolves.toEqual([expect.objectContaining({ id: 1, data: expect.objectContaining({ terminal: true }) })]);
    expect(attempts).toBe(3);
  });

  it("reuses the same lifecycle and expected-turn marker after an ambiguous Redis response", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_ambiguous", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));
    let attempts = 0;
    redis.eval.mockImplementation(async (script: string, keyCount: number) => {
      if (keyCount !== 7 || !script.includes("forcedResult")) return 1;
      attempts += 1;
      if (attempts === 1) throw new Error("connection reset after Redis committed");
      const completion = { type: "turn_completed", turnId: "t_ambiguous", summary: "Saved work preserved" };
      const terminal = { terminal: true, code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true, turnId: "t_ambiguous" };
      return ["CACHED", "8", JSON.stringify(completion), "9", JSON.stringify(terminal)];
    });

    await terminalizeLog("s_ambiguous", { code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true }, forcedScope("s_ambiguous", "sandbox-old"));

    const forceCalls = redis.eval.mock.calls.filter((call) => call[1] === 7 && String(call[0]).includes("forcedResult"));
    expect(forceCalls).toHaveLength(2);
    expect(forceCalls[0]?.[6]).toBe("atoms:session:s_ambiguous:forced-terminal:sandbox-old:t_ambiguous");
    expect(forceCalls[1]?.[6]).toBe(forceCalls[0]?.[6]);
    expect(forceCalls[1]?.[14]).toBe("t_ambiguous");
  });

  it("does not retry or close a newer turn when forced terminalization is fenced", async () => {
    vi.useFakeTimers();
    try {
      const turn = await beginTurn("s_fenced", 90_000);
      redis.get.mockResolvedValue(JSON.stringify(turn));
      redis.eval.mockImplementation(async (script: string, keyCount: number) => {
        if (keyCount === 7 && script.includes("forcedResult")) return ["FENCED", "0", "", "0", ""];
        return 1;
      });

      await expect(
        terminalizeLog("s_fenced", { code: "SESSION_EXPIRED", message: "Runtime expired", restorable: true }, forcedScope("s_fenced", "sandbox-old"))
      ).rejects.toMatchObject({ code: "TERMINALIZATION_FENCED" });
      expect(redis.eval.mock.calls.filter((call) => call[1] === 7)).toHaveLength(1);

      redis.eval.mockClear();
      await vi.advanceTimersByTimeAsync(5_001);
      expect(redis.eval.mock.calls.some((call) => call[1] === 1 && String(call[0]).includes("heartbeatAt"))).toBe(true);
      await endTurn("s_fenced", { turnId: turn.turnId });
    } finally {
      vi.useRealTimers();
    }
  });

  it("atomically appends the terminal event, releases the turn, and fans out the same boundary", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_atomic", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));

    await endTurn("s_turn", { turnId: "t_atomic", status: "failed", error: "provider disconnected" });

    const finalizeCall = findFinalizeCall("t_atomic");
    expect(finalizeCall).toBeDefined();
    expect(String(finalizeCall?.[0])).toContain('redis.call("XADD"');
    expect(String(finalizeCall?.[0])).toContain('redis.call("DEL", KEYS[3], KEYS[4], KEYS[6])');
    expect(String(finalizeCall?.[0])).toContain('redis.call("PUBLISH"');
    expect(String(finalizeCall?.[0])).toContain('redis.call("GET", KEYS[6])');
    expect(String(finalizeCall?.[0])).toContain("payload.fileDiff = projection.fileDiff");
    expect(String(finalizeCall?.[0])).toContain("local encoded = cjson.encode(payload)");
    expect(redis.del).not.toHaveBeenCalledWith(expect.stringContaining(":s_turn:turn"));
  });

  it("persists the turn id on the completion boundary", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_current", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));
    await endTurn("s_turn", { turnId: "t_current" });

    await vi.waitFor(() => {
      const publishCall = findFinalizeCall("t_current");
      expect(publishCall).toBeDefined();
      expect(JSON.parse(String(publishCall?.[9]))).toEqual(expect.objectContaining({ __turnEnd: true, turnId: "t_current" }));
    });
  });

  it("does not resolve endTurn before the terminal boundary is durable", async () => {
    let releaseTerminal!: () => void;
    const terminalGate = new Promise<void>((resolve) => {
      releaseTerminal = resolve;
    });
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_wait", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));
    redis.eval.mockImplementation(async (_script: string, keyCount: number) => {
      if (keyCount === 6) await terminalGate;
      return 1;
    });

    let resolved = false;
    const ending = endTurn("s_turn", { turnId: "t_wait" }).then(() => {
      resolved = true;
    });
    await vi.waitFor(() => expect(redis.eval.mock.calls.some((call) => call[1] === 6)).toBe(true));
    expect(resolved).toBe(false);
    releaseTerminal();
    await ending;
    expect(resolved).toBe(true);
  });

  it("stops the heartbeat when terminal persistence throws", async () => {
    vi.useFakeTimers();
    try {
      const turn = await beginTurn("s_terminal_error");
      redis.get.mockResolvedValue(JSON.stringify(turn));
      redis.eval.mockImplementation(async (_script: string, keyCount: number) => {
        if (keyCount === 6) throw new Error("redis unavailable");
        return 1;
      });

      await expect(endTurn("s_terminal_error", { turnId: turn.turnId })).rejects.toThrow("redis unavailable");
      redis.eval.mockClear();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(redis.eval).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("stops the turn heartbeat when reading terminal state throws", async () => {
    vi.useFakeTimers();
    try {
      const turn = await beginTurn("s_terminal_read_error");
      redis.get.mockRejectedValue(new Error("redis read unavailable"));

      await expect(endTurn("s_terminal_read_error", { turnId: turn.turnId })).rejects.toThrow("redis read unavailable");
      redis.eval.mockClear();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(redis.eval).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("stops the turn heartbeat when another worker already removed the turn", async () => {
    vi.useFakeTimers();
    try {
      const turn = await beginTurn("s_terminal_missing");
      redis.get.mockResolvedValue(null);

      await expect(endTurn("s_terminal_missing", { turnId: turn.turnId })).resolves.toBeUndefined();
      redis.eval.mockClear();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(redis.eval).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("stops the old heartbeat when terminal CAS reports that the turn is already gone", async () => {
    vi.useFakeTimers();
    try {
      const turn = await beginTurn("s_terminal_cas");
      redis.get.mockResolvedValue(JSON.stringify(turn));
      redis.eval.mockImplementation(async (_script: string, keyCount: number) => (keyCount === 6 ? 0 : 1));

      await expect(endTurn("s_terminal_cas", { turnId: turn.turnId })).resolves.toBeUndefined();
      redis.eval.mockClear();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(redis.eval).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("publishes the authoritative terminal status with the completion boundary", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_failed", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));

    await endTurn("s_turn", { turnId: "t_failed", status: "failed", error: "Implementation verification failed.", diagnosticId: "a1b2c3d4" });

    await vi.waitFor(() => {
      const publishCall = findFinalizeCall("t_failed");
      expect(publishCall).toBeDefined();
      expect(JSON.parse(String(publishCall?.[9]))).toEqual(
        expect.objectContaining({
          type: "turn_completed",
          turnId: "t_failed",
          terminalStatus: "failed",
          error: "Implementation verification failed.",
          diagnosticId: "a1b2c3d4",
          summary: expect.any(String),
        })
      );
    });
  });

  it("publishes failed terminal public fields used by live SSE and replay", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_public", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));

    await endTurn("s_turn", {
      turnId: "t_public",
      status: "failed",
      error: "STUDIO_RUN_FAILED",
      diagnosticId: "cafebabe",
      code: "MODEL_PROVIDER_UNAVAILABLE",
      retryable: true,
      stage: "planning",
      source: { kind: "none", reason: "missing" },
      preview: "unavailable",
      lifecycleRevision: 0,
      summary: "The AI service connection ended before the task finished.",
    });

    await vi.waitFor(() => {
      const publishCall = findFinalizeCall("t_public");
      expect(publishCall).toBeDefined();
      expect(JSON.parse(String(publishCall?.[9]))).toEqual(
        expect.objectContaining({
          type: "turn_completed",
          turnId: "t_public",
          terminalStatus: "failed",
          diagnosticId: "cafebabe",
          code: "MODEL_PROVIDER_UNAVAILABLE",
          retryable: true,
          stage: "planning",
          source: { kind: "none", reason: "missing" },
          preview: "unavailable",
          lifecycleRevision: 0,
          durationMs: expect.any(Number),
        })
      );
    });
  });

  it("keeps partial file changes in an atomic failed terminal snapshot", async () => {
    redis.get.mockResolvedValue(
      JSON.stringify({ turnId: "t_failed_files", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 })
    );

    await endTurn("s_turn", {
      turnId: "t_failed_files",
      status: "failed",
      error: "sandbox stopped",
      summary: "The build environment stopped before the update could finish. Your activity and saved work are preserved.",
      fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 8, deletions: 1 }],
    });

    await vi.waitFor(() => {
      const publishCall = findFinalizeCall("t_failed_files");
      expect(publishCall).toBeDefined();
      expect(JSON.parse(String(publishCall?.[9]))).toEqual(
        expect.objectContaining({
          type: "turn_completed",
          turnId: "t_failed_files",
          terminalStatus: "failed",
          summary: "The build environment stopped before the update could finish. Your activity and saved work are preserved.",
          fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 8, deletions: 1 }],
        })
      );
    });
  });

  it("publishes the successful summary and file diff on the terminal boundary", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_success", active: true, startedAt: 90_000, ownerInstanceId: "worker-a", heartbeatAt: 99_000 }));

    await endTurn("s_turn", {
      turnId: "t_success",
      status: "completed",
      summary: "ETH pricing is now included.",
      fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 12, deletions: 2 }],
    });

    await vi.waitFor(() => {
      const publishCall = findFinalizeCall("t_success");
      expect(publishCall).toBeDefined();
      expect(JSON.parse(String(publishCall?.[9]))).toEqual(
        expect.objectContaining({
          type: "turn_completed",
          turnId: "t_success",
          terminalStatus: "completed",
          summary: "ETH pricing is now included.",
          fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 12, deletions: 2 }],
        })
      );
    });
  });

  it("does not let a stale producer close a newer turn", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ turnId: "t_new", active: true, startedAt: 90_000, ownerInstanceId: "worker-b", heartbeatAt: 99_000 }));

    await endTurn("s_turn", { turnId: "t_old" });

    expect(redis.eval).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
  });

  it("fences a delayed event from a turn that has already ended", async () => {
    publishEvent("s_turn", { type: "tool_output", turnId: "t_old", toolOutput: { toolUseId: "tool-1", content: "late" } });

    await vi.waitFor(() => expect(redis.eval).toHaveBeenCalled());
    const publishCall = redis.eval.mock.calls.at(-1);
    expect(publishCall?.[1]).toBe(5);
    expect(String(publishCall?.[0])).toContain("turn.turnId ~= ARGV[4]");
    expect(String(publishCall?.[0])).toContain("payload.fileEdit.path");
    expect(publishCall?.[4]).toBe("atoms:session:s_turn:turn");
    expect(publishCall?.[6]).toBe("atoms:session:s_turn:turn-projection");
    expect(publishCall?.[10]).toBe("t_old");
  });

  it("scopes cancellation to one turn id", async () => {
    await requestTurnCancellation("s_turn", "t_old");
    expect(redis.set).toHaveBeenCalledWith(expect.stringContaining(":s_turn:turn-cancel:t_old"), "1", "EX", expect.any(Number));

    redis.get.mockImplementation(async (key: string) => (key.endsWith(":t_old") ? "1" : null));
    await expect(isTurnCancellationRequested("s_turn", "t_old")).resolves.toBe(true);
    await expect(isTurnCancellationRequested("s_turn", "t_new")).resolves.toBe(false);
  });
});

it("preserves the adjusted timer on status polling and terminal replay", async () => {
  const turn = { active: true, turnId: "t_pause", startedAt: 10_000, workStartedAt: 95_000, heartbeatAt: 99_000 };
  redis.get.mockResolvedValue(JSON.stringify(turn));
  redis.eval.mockResolvedValueOnce([1, 0]).mockResolvedValue(1);
  await expect(getTurnStatusEnvelope("s_pause")).resolves.toMatchObject({ activeTurnStartedAt: 95_000 });
  await endTurn("s_pause", { turnId: turn.turnId });
  expect(JSON.parse(String(findFinalizeCall(turn.turnId)?.[9]))).toMatchObject({ turnStartedAt: 95_000, durationMs: 5000 });
});
