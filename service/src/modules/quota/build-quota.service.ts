import { HttpException, HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import type Redis from "ioredis";
import { randomUUID } from "node:crypto";
import { loadStudioLimits, type StudioLimits } from "@/config/limits";
import { RedisClient } from "@/infra/redis/redis.module";

const RUNNING_KEY = "atoms:quota:running";
const SLOT_TTL_MS = 180_000;
const SLOT_RENEW_MS = 60_000;
const DAY_KEY_TTL_SECONDS = 2 * 24 * 60 * 60;

/**
 * Check and reserve in one step, so parallel requests cannot pass the same
 * check. Returns 0 when reserved, otherwise the limit that was hit.
 */
const RESERVE_SCRIPT = `
redis.call("ZREMRANGEBYSCORE", KEYS[3], "-inf", ARGV[1])
if tonumber(redis.call("GET", KEYS[1]) or "0") >= tonumber(ARGV[4]) then return 1 end
if tonumber(redis.call("GET", KEYS[2]) or "0") >= tonumber(ARGV[5]) then return 2 end
if redis.call("ZCARD", KEYS[3]) >= tonumber(ARGV[6]) then return 3 end
redis.call("INCR", KEYS[1])
redis.call("EXPIRE", KEYS[1], ARGV[7])
redis.call("INCR", KEYS[2])
redis.call("EXPIRE", KEYS[2], ARGV[7])
redis.call("ZADD", KEYS[3], ARGV[2], ARGV[3])
return 0
`;

export interface BuildQuotaReservation {
  /** The turn was accepted: keep the daily count and hold the slot until release(). */
  commit(): void;
  readonly committed: boolean;
  /** The turn never started: give back both the daily count and the slot. */
  refund(): Promise<void>;
  /** The turn finished: free the concurrency slot only. */
  release(): Promise<void>;
}

export interface BuildQuotaUsage {
  usedToday: number;
  dailyLimit: number;
  remainingToday: number;
}

export function quotaDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(now);
}

@Injectable()
export class BuildQuotaService {
  private readonly log = new Logger(BuildQuotaService.name);
  private readonly limits: StudioLimits = loadStudioLimits();

  constructor(@Inject(RedisClient) private readonly redis: Redis) {}

  async usage(userId: string): Promise<BuildQuotaUsage | null> {
    if (!this.limits.generationLimitsEnabled) return null;
    const day = quotaDay(new Date());
    const [mine, all] = await this.redis.mget(this.visitorKey(day, userId), this.globalKey(day));
    const usedToday = Number(mine ?? 0);
    const dailyLimit = this.limits.dailyTurnsPerVisitor;
    const remainingToday = Math.max(0, Math.min(dailyLimit - usedToday, this.limits.dailyTurnsGlobal - Number(all ?? 0)));
    return { usedToday, dailyLimit, remainingToday };
  }

  async reserve(userId: string): Promise<BuildQuotaReservation | null> {
    if (!this.limits.generationLimitsEnabled) return null;
    const day = quotaDay(new Date());
    const visitorKey = this.visitorKey(day, userId);
    const globalKey = this.globalKey(day);
    const slot = randomUUID();
    const now = Date.now();
    const outcome = await this.redis.eval(
      RESERVE_SCRIPT,
      3,
      visitorKey,
      globalKey,
      RUNNING_KEY,
      now,
      now + SLOT_TTL_MS,
      slot,
      this.limits.dailyTurnsPerVisitor,
      this.limits.dailyTurnsGlobal,
      this.limits.concurrentBuilds,
      DAY_KEY_TTL_SECONDS
    );
    if (Number(outcome) !== 0) this.reject(Number(outcome));

    // A crashed process stops renewing, so its slot frees itself after the TTL.
    const renew = setInterval(() => {
      this.redis.zadd(RUNNING_KEY, "XX", Date.now() + SLOT_TTL_MS, slot).catch((error) => this.log.warn(`slot renew failed: ${String(error)}`));
    }, SLOT_RENEW_MS);
    renew.unref();

    let committed = false;
    let settled = false;
    const settle = async (refundDay: boolean) => {
      if (settled) return;
      settled = true;
      clearInterval(renew);
      const tx = this.redis.multi().zrem(RUNNING_KEY, slot);
      if (refundDay) tx.decr(visitorKey).decr(globalKey);
      await tx.exec().catch((error) => this.log.warn(`quota settle failed: ${String(error)}`));
    };
    return {
      commit: () => {
        committed = true;
      },
      get committed() {
        return committed;
      },
      refund: () => settle(true),
      release: () => settle(false),
    };
  }

  private reject(outcome: number): never {
    const { dailyTurnsPerVisitor, concurrentBuilds } = this.limits;
    const [code, message] =
      outcome === 1
        ? ["DAILY_LIMIT_REACHED", `You have used today's ${dailyTurnsPerVisitor} builds. The limit resets at midnight UTC+8. Existing apps remain available.`]
        : outcome === 2
          ? ["SITE_DAILY_LIMIT_REACHED", "This site has used today's build quota. The limit resets at midnight UTC+8."]
          : ["BUILD_QUEUE_FULL", `${concurrentBuilds} builds are already running. Try again shortly. This attempt was not counted.`];
    throw new HttpException({ code, message, retryable: outcome === 3 }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private visitorKey(day: string, userId: string): string {
    return `atoms:quota:${day}:visitor:${userId}`;
  }

  private globalKey(day: string): string {
    return `atoms:quota:${day}:all`;
  }
}
