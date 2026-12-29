import RedisMock from "ioredis-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BuildQuotaService, quotaDay } from "@/modules/quota/build-quota.service";
import { endTurn } from "@/lib/session-events";
import { settleTurn } from "@/modules/app/turn/settle-turn";

vi.mock("@/lib/session-events", () => ({ endTurn: vi.fn() }));
vi.mock("@/modules/app/studio-build-event.repository", () => ({
  createPrismaStudioTerminalJournal: () => ({}),
  persistStudioTerminalEvent: vi.fn(),
  isMissingStudioLifecycleTable: () => false,
}));

describe("quota charged to a dispatched turn", () => {
  const redis = new RedisMock();
  const day = quotaDay(new Date());
  const counts = () => redis.mget("atoms:quota:" + day + ":visitor:a", "atoms:quota:" + day + ":all");
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("STUDIO_GENERATION_LIMITS", "on");
    vi.stubEnv("LIMIT_DAILY_TURNS_PER_VISITOR", "5");
    vi.stubEnv("LIMIT_DAILY_TURNS_GLOBAL", "10");
    await redis.flushall();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  async function dispatch() {
    const quota = new BuildQuotaService(redis as never);
    const prior = (await quota.reserve("a"))!;
    prior.commit();
    await prior.started();
    await prior.release();
    const reservation = (await quota.reserve("a"))!;
    reservation.commit();
    await reservation.started();
    expect(await counts()).toEqual(["2", "2"]);
    const settle = (error?: string, delivered = false, prior?: object, status = "completed") =>
      settleTurn({
        runtimeSessionId: "sid",
        buildSessionId: "app",
        turnId: "turn",
        responseLanguage: "Chinese",
        diagnosticId: "sample",
        turnStartedAt: Date.now(),
        current: { session: null },
        result: { files: [], error, delivered, requiresSnapshot: true },
        params: { reservation },
        terminalOutcome: { status },
        services: { prisma: { studioBuildExecution: { findUnique: async () => prior } }, log: { warn: vi.fn(), error: vi.fn() } },
      } as never);
    return { quota, reservation, settle };
  }
  it.each(["upstream stream interrupted", "Build failed", "Studio completion verification failed.", undefined])(
    "refunds %s before publishing a failed terminal",
    async (error) => {
      const { quota, reservation, settle } = await dispatch();
      let atTerminal;
      vi.mocked(endTurn).mockImplementationOnce(async () => {
        atTerminal = await counts();
      });
      await settle(error);
      expect(endTurn).toHaveBeenCalledWith("sid", expect.objectContaining({ status: "failed" }));
      expect(atTerminal).toEqual(["1", "1"]);
      await Promise.all([reservation.fail(), reservation.fail(), reservation.release(), reservation.refund()]);
      expect(await counts()).toEqual(["1", "1"]);
      expect(await redis.zcard("atoms:quota:running")).toBe(0);
      expect(await quota.usage("a")).toMatchObject({ usedToday: 1, remainingToday: 4 });
    }
  );
  it.each([
    { delivered: true },
    { delivered: true, error: "late error" },
    { prior: { status: "DELIVERED" }, error: "late error" },
    { prior: { terminalEventId: "term_turn", settlement: { terminalStatus: "completed" } }, error: "late error" },
    { status: "cancelled" },
  ])("does not reimburse a delivered or cancelled turn %#", async ({ delivered, error, prior, status }) => {
    const { reservation, settle } = await dispatch();
    await settle(error, delivered, prior, status);
    await reservation.release();
    await reservation.fail();
    expect(await counts()).toEqual(["2", "2"]);
    expect(await redis.zcard("atoms:quota:running")).toBe(0);
  });
  it.each(["before", "after"])("settles once after losing a refund response %s execution", async (phase) => {
    const { reservation } = await dispatch();
    const evalScript = redis.eval.bind(redis);
    const fault = vi.spyOn(redis, "eval").mockImplementationOnce(async (...args: Parameters<typeof evalScript>) => {
      if (phase === "after") await evalScript(...args);
      throw new Error("lost");
    });
    await Promise.all([reservation.fail(), reservation.release(), reservation.fail()]);
    expect(fault).toHaveBeenCalledTimes(2);
    expect(await counts()).toEqual(["1", "1"]);
  });
  it("retains the refund decision after all immediate attempts fail", async () => {
    const { reservation } = await dispatch();
    const fault = vi.spyOn(redis, "eval").mockRejectedValue(new Error("offline"));
    await reservation.fail();
    expect(await counts()).toEqual(["2", "2"]);
    fault.mockRestore();
    await reservation.release();
    expect(await counts()).toEqual(["1", "1"]);
  });
});
