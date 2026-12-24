import { type SessionRecord } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { AppDeployJobState, AppDeployState } from "../studio-turn-support";
import { type StudioPublishResources } from "./resources";

export function deployStateKey(resources: StudioPublishResources, sessionId: string): string {
  return `atoms:app-deploy:${sessionId}:state`;
}

export function deployStreamKey(resources: StudioPublishResources, sessionId: string): string {
  return `atoms:app-deploy:${sessionId}:events`;
}

export function deploySeqKey(resources: StudioPublishResources, sessionId: string): string {
  return `atoms:app-deploy:${sessionId}:seq`;
}

export function deployChannelKey(resources: StudioPublishResources, sessionId: string): string {
  return `atoms:app-deploy:${sessionId}:pub`;
}

export function deployQuotaLockKey(resources: StudioPublishResources, userId: string): string {
  return `atoms:app-deploy-quota:${userId}`;
}

export function parseDeployState(resources: StudioPublishResources, raw: string | null): AppDeployState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AppDeployState>;
    if (parsed.state === "running" || parsed.state === "done" || parsed.state === "error" || parsed.state === "cancelled") {
      return {
        state: parsed.state,
        phase: typeof parsed.phase === "string" ? parsed.phase : null,
        logs: Array.isArray(parsed.logs) ? parsed.logs.filter((line): line is string => typeof line === "string").slice(-200) : [],
        ...(typeof parsed.url === "string" ? { url: parsed.url } : {}),
        ...(typeof parsed.flyAppName === "string" ? { flyAppName: parsed.flyAppName } : {}),
        ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
        startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : Date.now(),
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
        lastEventId: typeof parsed.lastEventId === "number" ? parsed.lastEventId : 0,
      };
    }
  } catch {
    /* ignore malformed deploy state */
  }
  return null;
}

export async function readDeployState(resources: StudioPublishResources, sessionId: string): Promise<AppDeployState | null> {
  return parseDeployState(resources, await getRuntimeRedis().get(deployStateKey(resources, sessionId)));
}

export function deployLookupIds(
  resources: StudioPublishResources,
  requestedId: string,
  resolved: {
    session?: SessionRecord | null;
    buildSession?: {
      id: string;
      runtimeSessionId: string | null;
    } | null;
    agent?: {
      id: string;
      sid: string | null;
    } | null;
  }
): string[] {
  const ids = [
    requestedId,
    resolved.session?.sessionId,
    resolved.buildSession?.id,
    resolved.buildSession?.runtimeSessionId,
    resolved.agent?.sid,
    resolved.agent?.id,
  ];
  return Array.from(new Set(ids.map((value) => value?.trim()).filter((value): value is string => Boolean(value))));
}

export async function readFirstDeployState(resources: StudioPublishResources, ids: string[]): Promise<{ id: string; status: AppDeployState | null }> {
  const fallbackId = ids[0] ?? "";
  for (const id of ids) {
    const status = await readDeployState(resources, id);
    if (status) return { id, status };
  }
  return { id: fallbackId, status: null };
}

export async function initDeployState(resources: StudioPublishResources, sessionId: string): Promise<void> {
  const now = Date.now();
  const redis = getRuntimeRedis();
  await redis
    .multi()
    .del(deployStreamKey(resources, sessionId), deploySeqKey(resources, sessionId))
    .set(
      deployStateKey(resources, sessionId),
      JSON.stringify({
        state: "running",
        phase: "checking",
        logs: ["Publish started."],
        startedAt: now,
        updatedAt: now,
        lastEventId: 0,
      } satisfies AppDeployState),
      "PX",
      E2B_MAX_TIMEOUT_MS
    )
    .exec();
}

export async function recordDeployFrame(resources: StudioPublishResources, sessionId: string, frame: Record<string, unknown>): Promise<void> {
  const redis = getRuntimeRedis();
  const eventId = Number(await redis.incr(deploySeqKey(resources, sessionId)));
  const existing = await readDeployState(resources, sessionId);
  const current: AppDeployState =
    existing ??
    ({
      state: "running",
      phase: null,
      logs: [],
      startedAt: Date.now(),
      updatedAt: Date.now(),
      lastEventId: 0,
    } satisfies AppDeployState);
  const logs = current.logs.slice(-200);
  const pushLog = (line: string) => {
    const trimmed = line.trim();
    if (trimmed) logs.push(trimmed);
  };
  if (typeof frame.message === "string") pushLog(frame.message);
  if (typeof frame.log === "string") {
    for (const line of frame.log.replace(/\r/g, "").split("\n")) pushLog(line);
  }

  let nextState: AppDeployJobState = current.state;
  let nextError = current.error;
  let nextUrl = current.url;
  let nextFlyAppName = current.flyAppName;
  const deployed = frame.deployed as { url?: unknown; flyAppName?: unknown } | undefined;
  if (deployed && typeof deployed.url === "string") {
    nextState = "done";
    nextUrl = deployed.url;
    if (typeof deployed.flyAppName === "string") nextFlyAppName = deployed.flyAppName;
  }
  if (frame.cancelled === true || frame.phase === "cancelled") {
    nextState = "cancelled";
  }
  if (typeof frame.error === "string") {
    nextState = "error";
    nextError = frame.error;
  }
  const next: AppDeployState = {
    state: nextState,
    phase: typeof frame.phase === "string" ? frame.phase : current.phase,
    logs: logs.slice(-200),
    ...(nextUrl ? { url: nextUrl } : {}),
    ...(nextFlyAppName ? { flyAppName: nextFlyAppName } : {}),
    ...(nextError ? { error: nextError } : {}),
    startedAt: current.startedAt,
    updatedAt: Date.now(),
    lastEventId: eventId,
  };
  const payload = JSON.stringify(frame);
  await redis
    .multi()
    .xadd(deployStreamKey(resources, sessionId), "MAXLEN", "~", "1000", "*", "id", String(eventId), "data", payload)
    .expire(deployStreamKey(resources, sessionId), Math.ceil(E2B_MAX_TIMEOUT_MS / 1000))
    .expire(deploySeqKey(resources, sessionId), Math.ceil(E2B_MAX_TIMEOUT_MS / 1000))
    .set(deployStateKey(resources, sessionId), JSON.stringify(next), "PX", E2B_MAX_TIMEOUT_MS)
    .publish(deployChannelKey(resources, sessionId), JSON.stringify({ id: eventId, data: frame }))
    .exec();
}

export async function finishDeployState(resources: StudioPublishResources, sessionId: string, fallbackState: AppDeployJobState): Promise<void> {
  const current = await readDeployState(resources, sessionId);
  if (!current || current.state !== "running") return;
  const next: AppDeployState = {
    ...current,
    state: fallbackState,
    updatedAt: Date.now(),
  };
  await getRuntimeRedis().set(deployStateKey(resources, sessionId), JSON.stringify(next), "PX", E2B_MAX_TIMEOUT_MS);
}

export async function clearDeployRuntimeKeys(resources: StudioPublishResources, ids: Iterable<string | null | undefined>) {
  const keys = new Set<string>();
  for (const raw of ids) {
    const id = raw?.trim();
    if (!id) continue;
    keys.add(resources.runtime.deployLockKey(id));
    keys.add(deployStateKey(resources, id));
    keys.add(deployStreamKey(resources, id));
    keys.add(deploySeqKey(resources, id));
    keys.add(resources.runtime.deployPreviewPausedKey(id));
  }
  if (keys.size > 0) {
    await getRuntimeRedis()
      .del(...Array.from(keys))
      .catch(() => {});
  }
}
