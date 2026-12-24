import { createHash, randomUUID } from "node:crypto";
import type { SessionKey, SessionStore, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import type Redis from "ioredis";
import { getRuntimeRedis } from "./runtime-redis";

const STORE_PREFIX = "atoms:studio-agent-sdk:v1";
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
// Bump this whenever the prompt/session replay contract changes. Reusing a
// transcript written under an older contract can duplicate conversation
// history on every turn and permanently inflate the SDK context window.
const SESSION_PROTOCOL_VERSION = "v2";

type SessionStoreRedis = Pick<Redis, "eval" | "lrange" | "smembers" | "zrevrange" | "del" | "sadd" | "sismember" | "srem" | "expire" | "zrem">;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function projectDigest(projectKey: string): string {
  return digest(projectKey).slice(0, 24);
}

function transcriptKey(key: SessionKey): string {
  const subpath = key.subpath ? `:${digest(key.subpath).slice(0, 20)}` : ":main";
  return `${STORE_PREFIX}:transcript:${projectDigest(key.projectKey)}:${key.sessionId}${subpath}`;
}

function seenKey(key: SessionKey): string {
  return `${transcriptKey(key)}:seen`;
}

function subkeysKey(key: Pick<SessionKey, "projectKey" | "sessionId">): string {
  return `${STORE_PREFIX}:subkeys:${projectDigest(key.projectKey)}:${key.sessionId}`;
}

function sessionsKey(projectKey: string): string {
  return `${STORE_PREFIX}:sessions:${projectDigest(projectKey)}`;
}

function resumableSessionsKey(projectKey: string): string {
  return `${STORE_PREFIX}:resumable:${projectDigest(projectKey)}`;
}

/** Stable UUID accepted by the SDK's `sessionId`/`resume` options. */
export function studioAgentSessionId(runtimeSessionId: string, agentKey: string): string {
  const bytes = Buffer.from(digest(`atoms:${SESSION_PROTOCOL_VERSION}:${runtimeSessionId}:${agentKey}`).slice(0, 32), "hex");
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A failed SDK process must never force the next turn to reuse its local session ID. */
export function newStudioAgentSessionId(): string {
  return randomUUID();
}

/** Redis-backed transcript mirror used to resume Agent SDK sessions across workers. */
export class RedisStudioAgentSessionStore implements SessionStore {
  constructor(
    private readonly redis: SessionStoreRedis = getRuntimeRedis(),
    private readonly ttlSeconds = DEFAULT_TTL_SECONDS
  ) {}

  async append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const encoded = entries.map((entry) => JSON.stringify(entry));
    const uuids = entries.map((entry) => entry.uuid ?? "");
    await this.redis.eval(
      `
local transcript = KEYS[1]
local seen = KEYS[2]
local subkeys = KEYS[3]
local sessions = KEYS[4]
local ttl = tonumber(ARGV[1])
local sessionId = ARGV[2]
local subpath = ARGV[3]
local now = tonumber(ARGV[4])
local count = tonumber(ARGV[5])
local offset = 6
for i = 1, count do
  local uuid = ARGV[offset]
  local payload = ARGV[offset + 1]
  offset = offset + 2
  if uuid == '' or redis.call('HSETNX', seen, uuid, '1') == 1 then
    redis.call('RPUSH', transcript, payload)
  end
end
if subpath ~= '' then redis.call('SADD', subkeys, subpath) end
redis.call('ZADD', sessions, now, sessionId)
redis.call('EXPIRE', transcript, ttl)
redis.call('EXPIRE', seen, ttl)
redis.call('EXPIRE', subkeys, ttl)
redis.call('EXPIRE', sessions, ttl)
return 1
      `,
      4,
      transcriptKey(key),
      seenKey(key),
      subkeysKey(key),
      sessionsKey(key.projectKey),
      this.ttlSeconds,
      key.sessionId,
      key.subpath ?? "",
      Date.now(),
      entries.length,
      ...entries.flatMap((_, index) => [uuids[index]!, encoded[index]!])
    );
  }

  async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
    const rows = await this.redis.lrange(transcriptKey(key), 0, -1);
    if (rows.length === 0) return null;
    return rows.map((row) => JSON.parse(row) as SessionStoreEntry);
  }

  async listSessions(projectKey: string): Promise<Array<{ sessionId: string; mtime: number }>> {
    const rows = await this.redis.zrevrange(sessionsKey(projectKey), 0, -1, "WITHSCORES");
    const sessions: Array<{ sessionId: string; mtime: number }> = [];
    for (let index = 0; index < rows.length; index += 2) {
      sessions.push({ sessionId: rows[index]!, mtime: Number(rows[index + 1] ?? 0) });
    }
    return sessions;
  }

  async listSubkeys(key: { projectKey: string; sessionId: string }): Promise<string[]> {
    return this.redis.smembers(subkeysKey(key));
  }

  async delete(key: SessionKey): Promise<void> {
    await this.redis.del(transcriptKey(key), seenKey(key));
  }

  async hasSession(projectKey: string, sessionId: string): Promise<boolean> {
    return (await this.redis.sismember(resumableSessionsKey(projectKey), sessionId)) === 1;
  }

  async latestResumableSession(projectKey: string): Promise<string | null> {
    const sessions = await this.listSessions(projectKey);
    for (const { sessionId } of sessions) {
      if (await this.hasSession(projectKey, sessionId)) return sessionId;
    }
    return null;
  }

  async markResumable(projectKey: string, sessionId: string): Promise<void> {
    const key = resumableSessionsKey(projectKey);
    await this.redis.sadd(key, sessionId);
    await this.redis.expire(key, this.ttlSeconds);
  }

  async resetSession(projectKey: string, sessionId: string): Promise<void> {
    const baseKey = { projectKey, sessionId };
    const subpaths = await this.redis.smembers(subkeysKey(baseKey));
    const keys = [transcriptKey(baseKey), seenKey(baseKey), subkeysKey(baseKey)];
    for (const subpath of subpaths) {
      const subkey = { ...baseKey, subpath };
      keys.push(transcriptKey(subkey), seenKey(subkey));
    }
    await this.redis.del(...keys);
    await this.redis.srem(resumableSessionsKey(projectKey), sessionId);
    await this.redis.zrem(sessionsKey(projectKey), sessionId);
  }
}

/**
 * The SDK derives `projectKey` from cwd. Studio needs a tenant/session scope
 * instead, otherwise every service worker shares one project namespace.
 */
export class ScopedStudioAgentSessionStore implements SessionStore {
  constructor(
    private readonly delegate: RedisStudioAgentSessionStore,
    private readonly projectScope: string
  ) {}

  private key(key: SessionKey): SessionKey {
    return { ...key, projectKey: this.projectScope };
  }

  append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void> {
    return this.delegate.append(this.key(key), entries);
  }

  load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
    return this.delegate.load(this.key(key));
  }

  listSessions(): Promise<Array<{ sessionId: string; mtime: number }>> {
    return this.delegate.listSessions(this.projectScope);
  }

  listSubkeys(key: { projectKey: string; sessionId: string }): Promise<string[]> {
    return this.delegate.listSubkeys({ ...key, projectKey: this.projectScope });
  }

  delete(key: SessionKey): Promise<void> {
    return this.delegate.delete(this.key(key));
  }
}
