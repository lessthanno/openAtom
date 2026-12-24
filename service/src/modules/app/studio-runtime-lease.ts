import { randomUUID } from "node:crypto";

export interface StudioRuntimeLeaseRedis {
  set(key: string, value: string, px: "PX", ttlMs: number, nx: "NX"): Promise<"OK" | null>;
  eval(script: string, keyCount: number, ...args: string[]): Promise<unknown>;
}

export interface StudioRuntimeLease {
  readonly key: string;
  readonly token: string;
  renew(): Promise<boolean>;
  isCurrent(): Promise<boolean>;
  release(): Promise<boolean>;
}

export interface AcquireStudioRuntimeLeaseOptions {
  ttlMs: number;
  renewIntervalMs?: number;
  tokenFactory?: () => string;
  autoRenew?: boolean;
  signal?: AbortSignal;
}

export interface ReplaceStudioRuntimeLeaseResult {
  lease: StudioRuntimeLease;
  displacedToken: string | null;
}

export class StudioRuntimeLeaseLostError extends Error {
  constructor() {
    super("Studio runtime restore lease was superseded");
    this.name = "StudioRuntimeLeaseLostError";
  }
}

const COMPARE_AND_RENEW_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
return 0
`;

const COMPARE_AND_DELETE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

const COMPARE_TOKEN_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return 1
end
return 0
`;

const REPLACE_LEASE_SCRIPT = `
local previous = redis.call("GET", KEYS[1])
redis.call("PSETEX", KEYS[1], ARGV[2], ARGV[1])
return previous or ""
`;

export function studioRuntimeLeaseKey(userId: string, buildRef: string): string {
  return `atoms:app-runtime:${userId}:${buildRef}`;
}

function createStudioRuntimeLease(redis: StudioRuntimeLeaseRedis, key: string, token: string, options: AcquireStudioRuntimeLeaseOptions): StudioRuntimeLease {
  let released = false;
  let renewTimer: ReturnType<typeof setInterval> | undefined;

  const stopRenewal = () => {
    if (!renewTimer) return;
    clearInterval(renewTimer);
    renewTimer = undefined;
  };

  const renew = async (): Promise<boolean> => {
    if (released) return false;
    const renewed = await redis.eval(COMPARE_AND_RENEW_SCRIPT, 1, key, token, String(options.ttlMs));
    if (Number(renewed) !== 1) stopRenewal();
    return Number(renewed) === 1;
  };

  const release = async (): Promise<boolean> => {
    if (released) return false;
    released = true;
    stopRenewal();
    const deleted = await redis.eval(COMPARE_AND_DELETE_SCRIPT, 1, key, token);
    return Number(deleted) === 1;
  };

  const isCurrent = async (): Promise<boolean> => {
    if (released) return false;
    const matches = await redis.eval(COMPARE_TOKEN_SCRIPT, 1, key, token);
    return Number(matches) === 1;
  };

  if (options.autoRenew !== false && !options.signal?.aborted) {
    const renewIntervalMs = options.renewIntervalMs ?? Math.max(1_000, Math.floor(options.ttlMs / 3));
    renewTimer = setInterval(() => {
      void renew().catch(() => {
        // A transient renewal error is retried on the next interval. Token CAS
        // still prevents this holder from releasing or renewing a successor.
      });
    }, renewIntervalMs);
    renewTimer.unref?.();
    options.signal?.addEventListener(
      "abort",
      () => {
        stopRenewal();
      },
      { once: true }
    );
  }

  return { key, token, renew, isCurrent, release };
}

/** Acquire a renewable, token-fenced Redis lease for Preview restoration. */
export async function acquireStudioRuntimeLease(
  redis: StudioRuntimeLeaseRedis,
  key: string,
  options: AcquireStudioRuntimeLeaseOptions
): Promise<StudioRuntimeLease | null> {
  const token = (options.tokenFactory ?? randomUUID)();
  const acquired = await redis.set(key, token, "PX", options.ttlMs, "NX");
  if (acquired !== "OK") return null;
  return createStudioRuntimeLease(redis, key, token, options);
}

/**
 * Give an accepted build turn ownership of the app runtime immediately.
 * Preview restoration is best-effort and must yield without delaying the turn.
 */
export async function replaceStudioRuntimeLease(
  redis: StudioRuntimeLeaseRedis,
  key: string,
  options: AcquireStudioRuntimeLeaseOptions
): Promise<ReplaceStudioRuntimeLeaseResult> {
  const token = (options.tokenFactory ?? randomUUID)();
  const previous = await redis.eval(REPLACE_LEASE_SCRIPT, 1, key, token, String(options.ttlMs));
  const displacedToken = typeof previous === "string" && previous.length > 0 ? previous : null;
  return {
    lease: createStudioRuntimeLease(redis, key, token, options),
    displacedToken,
  };
}
