import { HttpException, HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import type Redis from "ioredis";
import { randomUUID } from "node:crypto";
import { loadStudioLimits, type StudioLimits } from "@/config/limits";
import { RedisClient } from "@/infra/redis/redis.module";

const RUNNING_KEY = "atoms:quota:running";
const SLOT_TTL_MS = 180_000;
const SLOT_RENEW_MS = 60_000;
const DAY_KEY_TTL_SECONDS = 2 * 24 * 60 * 60;

// Only new reservations with positive evidence that the worker never claimed
// them are refundable on timeout. An active task, a legacy receipt or a missing
// receipt must not be treated as a failure just because a heartbeat stopped.
const REAP_PENDING = `
local expired = redis.call("ZRANGEBYSCORE", KEYS[3], "-inf", ARGV[1])
for _, slot in ipairs(expired) do
  local receipt = "atoms:quota:reservation:" .. slot
  if redis.call("GET", receipt) == "pending" then
    local mine = redis.call("GET", receipt .. ":visitor")
    local site = redis.call("GET", receipt .. ":site")
    if mine and site then
      if tonumber(redis.call("GET", mine) or "0") > 0 then redis.call("DECR", mine) end
      if tonumber(redis.call("GET", site) or "0") > 0 then redis.call("DECR", site) end
      redis.call("SET", receipt, "closed", "EX", ${DAY_KEY_TTL_SECONDS})
      redis.call("DEL", receipt .. ":visitor", receipt .. ":site")
    end
  end
  redis.call("ZREM", KEYS[3], slot)
end
`;

const CLAIM_SCRIPT = `
local expiry = redis.call("ZSCORE", KEYS[1], ARGV[1])
if not expiry or tonumber(expiry) <= tonumber(ARGV[2]) then return 0 end
if redis.call("GET", KEYS[2]) ~= "pending" then return 0 end
redis.call("SET", KEYS[2], "running", "EX", ARGV[3])
redis.call("DEL", KEYS[2] .. ":visitor", KEYS[2] .. ":site")
return 1
`;

/**
 * Check and reserve in one step, so parallel requests cannot pass the same
 * check. Returns 0 when reserved, otherwise the limit that was hit.
 */
const RESERVE_SCRIPT = REAP_PENDING + `
local token = redis.call("GET", KEYS[4])
if token == "pending" then return 0 end
if token then return 3 end
if tonumber(redis.call("GET", KEYS[1]) or "0") >= tonumber(ARGV[4]) then return 1 end
if tonumber(redis.call("GET", KEYS[2]) or "0") >= tonumber(ARGV[5]) then return 2 end
if redis.call("ZCARD", KEYS[3]) >= tonumber(ARGV[6]) then return 3 end
redis.call("SET", KEYS[4], "pending", "EX", ARGV[7])
redis.call("SET", KEYS[4] .. ":visitor", KEYS[1], "EX", ARGV[7])
redis.call("SET", KEYS[4] .. ":site", KEYS[2], "EX", ARGV[7])
redis.call("INCR", KEYS[1])
redis.call("EXPIRE", KEYS[1], ARGV[7])
redis.call("INCR", KEYS[2])
redis.call("EXPIRE", KEYS[2], ARGV[7])
redis.call("ZADD", KEYS[3], ARGV[2], ARGV[3])
return 0
`;

// A slot can already have expired or been pruned. Only the longer-lived
// reservation token proves that these two original daily counters were billed.
const SETTLE_SCRIPT = `
local token = redis.call("GET", KEYS[4])
if token == "closed" then return 0 end
redis.call("ZREM", KEYS[3], ARGV[1])
redis.call("DEL", KEYS[4] .. ":visitor", KEYS[4] .. ":site")
if (token == "pending" or token == "running" or token == "held") and ARGV[2] == "1" then
  local mine = tonumber(redis.call("GET", KEYS[1]) or "0")
  local all = tonumber(redis.call("GET", KEYS[2]) or "0")
  if mine > 0 then redis.call("DECR", KEYS[1]) end
  if all > 0 then redis.call("DECR", KEYS[2]) end
end
redis.call("SET", KEYS[4], "closed", "EX", ARGV[3])
return 1
`;

export interface BuildQuotaReservation {
  /** The turn was accepted: keep the daily count and hold the slot until release(). */
  commit(): void;
  readonly committed: boolean;
  /** The worker must claim the dispatch before doing model or workspace work. */
  started(): Promise<void>;
  /** A failed turn with no delivery returns the original charge exactly once. */
  fail(): Promise<void>;
  /** The turn never started: give back both the daily count and the slot. */
  refund(): Promise<void>;
  /** Release the slot. Only a committed turn retains its daily charge. */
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
    const [mine, all] = await this.redis.eval(
      REAP_PENDING + 'return redis.call("MGET", KEYS[1], KEYS[2])', 3,
      this.visitorKey(day, userId), this.globalKey(day), RUNNING_KEY, Date.now()
    ) as [string | null, string | null];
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
    const tokenKey = `atoms:quota:reservation:${slot}`;
    const keys = [visitorKey, globalKey, RUNNING_KEY, tokenKey] as const;
    // ioredis may queue commands indefinitely. The same token makes a late
    // response, a reconnect replay and explicit retries safe in any order.
    let renew: NodeJS.Timeout | undefined;
    let retry: NodeJS.Timeout | undefined;
    let retries = 0;
    let committed = false;
    let closing = false;
    let failed = false;
    let settling: Promise<void> | undefined;
    const settleRedis = async (): Promise<void> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            this.redis.eval(SETTLE_SCRIPT, 4, ...keys, slot, committed && !failed ? "0" : "1", DAY_KEY_TTL_SECONDS),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error("Quota settlement timed out")), 500);
            }),
          ]);
          return;
        } catch {
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
        } finally {
          clearTimeout(timer);
        }
      }
      settling = undefined;
      if (retries++ < 12) {
        retry = setTimeout(() => void settle(), 5000);
        retry.unref();
      } else this.log.warn(`Quota settlement unconfirmed for ${slot}`);
    };
    const settle = (): Promise<void> => {
      closing = true;
      clearInterval(renew);
      clearTimeout(retry);
      return (settling ??= settleRedis());
    };
    let outcome: unknown;
    try {
      outcome = await this.redis.eval(
        RESERVE_SCRIPT,
        4,
        ...keys,
        now,
        now + SLOT_TTL_MS,
        slot,
        this.limits.dailyTurnsPerVisitor,
        this.limits.dailyTurnsGlobal,
        this.limits.concurrentBuilds,
        DAY_KEY_TTL_SECONDS
      );
    } catch (error) {
      // A lost reserve acknowledgement must not charge a turn we didn't start.
      await settle();
      throw error;
    }
    if (Number(outcome) !== 0) this.reject(Number(outcome));

    let claimed = false;
    const start = async () => {
      if (!committed || closing || claimed) throw new Error("Build reservation expired.");
      claimed = true;
      // A lost acknowledgement is ambiguous. Never dispatch on an unconfirmed
      // claim. The worker's failure handler can settle either state exactly once.
      const result = await this.redis.eval(CLAIM_SCRIPT, 2, RUNNING_KEY, tokenKey, slot, Date.now(), DAY_KEY_TTL_SECONDS);
      if (Number(result) !== 1 || closing) throw new Error("Build reservation expired.");
      renew = setInterval(() => {
        this.redis.zadd(RUNNING_KEY, "XX", Date.now() + SLOT_TTL_MS, slot).catch((error) => this.log.warn(`slot renew failed: ${String(error)}`));
      }, SLOT_RENEW_MS);
      renew.unref();
    };

    return {
      commit: () => {
        if (!closing) committed = true;
      },
      get committed() {
        return committed;
      },
      started: start,
      fail: () => {
        // Hold the first terminal decision across delayed Lua replies and retry timers.
        if (!closing) failed = true;
        return settle();
      },
      refund: () => (committed ? Promise.resolve() : settle()),
      release: settle,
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
