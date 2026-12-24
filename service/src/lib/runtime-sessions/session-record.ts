import { STUDIO_SANDBOX_LEASE_MS, STUDIO_PAUSE_ON_TIMEOUT } from "@/modules/app/studio-sandbox-lifetime";
import type { StudioRuntimeOwner } from "@/modules/app/studio-stream-probe";
import { getRuntimeRedis } from "../runtime-redis";

export type SessionState = "active" | "restoring" | "deploying" | "closing" | "expired";

export interface SessionRecord {
  sessionId: string;
  sandboxId: string;
  previewUrl: string;
  workDir: string;
  state: SessionState;
  turnCount: number;
  createdAt: number;
  lastActiveAt: number;
  userId?: string | null;
  buildSessionId?: string | null;
  flyAppName?: string;
  deployedUrl?: string;
  /** sid of the Agent this session was restored from, if any. archive uses
   *  it as the upsert key so re-publishing an existing app UPDATES the same
   *  Agent row instead of creating a new one every sandbox rebuild. */
  originSid?: string;
  /**
   * Cached result of the last `npm run build` run in this session.
   * - `true`  = prebuild passed in an isolated temp dir; UI may show
   *             "ready to publish", but deploySse still re-runs publish prep
   *             so live preview files are never mutated by background checks.
   * - `false` = prebuild failed; deploySse must re-run it (or fast-fail).
   * - `undefined` = not yet run (first turn, or session was DB-recovered).
   */
  prebuildPassed?: boolean;
  /**
   * Canonical fingerprint of dependency-related package.json fields after the
   * last successful `npm install` in this sandbox. When the fingerprint drifts,
   * preview flow should proactively sync deps instead of waiting for Next to
   * fail with "Module not found".
   */
  syncedDependencyFingerprint?: string;
  generation?: number;
  ownerKind?: StudioRuntimeOwner["ownerKind"];
  ownerId?: string | null;
}

// Keep the pointer long enough to reconnect after a one-hour compute lease.
export const MAX_SESSION_AGE_MS = STUDIO_PAUSE_ON_TIMEOUT ? 24 * STUDIO_SANDBOX_LEASE_MS : STUDIO_SANDBOX_LEASE_MS;

export const SESSION_TTL_SECONDS = Math.ceil(MAX_SESSION_AGE_MS / 1000);

const SESSION_KEY_PREFIX = "atoms:e2b:session:";

export const ALL_SESSIONS_KEY = "atoms:e2b:sessions";

const USER_SESSIONS_PREFIX = "atoms:e2b:user:";

export function sessionKey(sessionId: string): string {
  return `${SESSION_KEY_PREFIX}${sessionId}`;
}

export function userSessionsKey(userId: string): string {
  return `${USER_SESSIONS_PREFIX}${userId}:sessions`;
}

function encodeValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? "1" : "0";
  return String(value);
}

function decodeBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  return value === "1";
}

function decodeNumber(value: string | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function decodeSessionState(value: string | undefined): SessionState {
  if (value === "active" || value === "restoring" || value === "deploying" || value === "closing" || value === "expired") {
    return value;
  }
  return "active";
}

export function decodeSession(raw: Record<string, string>): SessionRecord | null {
  if (!raw.sessionId || !raw.sandboxId || !raw.previewUrl || !raw.workDir) {
    return null;
  }
  return {
    sessionId: raw.sessionId,
    sandboxId: raw.sandboxId,
    previewUrl: raw.previewUrl,
    workDir: raw.workDir,
    state: decodeSessionState(raw.state),
    turnCount: decodeNumber(raw.turnCount),
    createdAt: decodeNumber(raw.createdAt),
    lastActiveAt: decodeNumber(raw.lastActiveAt),
    userId: raw.userId || null,
    buildSessionId: raw.buildSessionId || null,
    flyAppName: raw.flyAppName || undefined,
    deployedUrl: raw.deployedUrl || undefined,
    originSid: raw.originSid || undefined,
    prebuildPassed: decodeBoolean(raw.prebuildPassed),
    syncedDependencyFingerprint: raw.syncedDependencyFingerprint || undefined,
    generation: decodeNumber(raw.generation),
    ownerKind: raw.ownerKind === "build" || raw.ownerKind === "preview" ? raw.ownerKind : "idle",
    ownerId: raw.ownerId || null,
  };
}

export async function hsetSessionFields(sessionId: string, fields: Record<string, unknown>): Promise<void> {
  const entries: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    const encoded = encodeValue(value);
    if (encoded !== null) entries.push(key, encoded);
  }
  if (entries.length === 0) return;
  const redis = getRuntimeRedis();
  await redis.hset(sessionKey(sessionId), ...entries);
  await redis.expire(sessionKey(sessionId), SESSION_TTL_SECONDS);
}
