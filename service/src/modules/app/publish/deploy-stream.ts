import type { AuthUser } from "@/common/guards/auth.guard";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { Readable } from "node:stream";
import { sseHeaders } from "../studio-turn-support";
import { type StudioPublishResources } from "./resources";
import { readFirstDeployState, deployLookupIds, deployChannelKey, deployStreamKey, readDeployState } from "./deploy-state";

export async function deployStatus(resources: StudioPublishResources, id: string, opts: { user?: AuthUser } = {}) {
  const resolved = await resources.refs.resolveOwnedAppRef(id, opts.user);
  const { status: cached } = await readFirstDeployState(resources, deployLookupIds(resources, id, resolved));
  const offline = resolved.agent?.status === "DRAFT" && !resolved.agent.deployedUrl;
  const status = offline && cached?.state === "done" ? null : cached;
  const buildSessionDeployUrl =
    resolved.buildSession?.builtAgentUrl && !/\.e2b\.app\b/i.test(resolved.buildSession.builtAgentUrl) ? resolved.buildSession.builtAgentUrl : null;
  const persistedDeployUrl = offline ? null : resolved.agent?.deployedUrl ?? buildSessionDeployUrl;
  const durableUrl = offline ? null : persistedDeployUrl ?? status?.url ?? null;
  const derivedFlyAppName = persistedDeployUrl?.match(/^https:\/\/([^.]+)\./)?.[1] ?? null;
  const durableFlyAppName = offline ? null : resolved.agent?.flyAppName ?? status?.flyAppName ?? derivedFlyAppName;
  return {
    ok: true,
    state: status?.state ?? (persistedDeployUrl ? "done" : "idle"),
    phase: status?.phase ?? null,
    logs: status?.logs ?? [],
    url: durableUrl,
    flyAppName: durableFlyAppName,
    error: status?.error ?? null,
    startedAt: status?.startedAt ?? null,
    updatedAt: status?.updatedAt ?? null,
    lastEventId: status?.lastEventId ?? 0,
  };
}

export function deployStream(
  resources: StudioPublishResources,
  id: string,
  fromId: number,
  opts: { user?: AuthUser } = {}
): { stream: Readable; headers: Record<string, string> } {
  const out = new Readable({ read() {} });
  let closed = false;
  let sub: ReturnType<typeof getRuntimeRedis> | null = null;
  const deliveredIds = new Set<number>();
  const heartbeat = setInterval(() => {
    if (!closed) out.push(`: keepalive ${Date.now()}\n\n`);
  }, 10_000);
  const writeEvent = (eventId: number, data: Record<string, unknown>) => {
    if (closed || eventId <= fromId) return;
    if (deliveredIds.has(eventId)) return;
    deliveredIds.add(eventId);
    out.push(`id: ${eventId}\n`);
    out.push(`data: ${JSON.stringify(data)}\n\n`);
  };
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    try {
      out.push("data: [DONE]\n\n");
    } catch {}
    try {
      out.push(null);
    } catch {}
    if (sub) {
      sub.disconnect();
      sub = null;
    }
  };

  (async () => {
    const resolved = await resources.refs.resolveOwnedAppRef(id, opts.user);
    const lookup = await readFirstDeployState(resources, deployLookupIds(resources, id, resolved));
    const streamId = lookup.id || id;
    const redis = getRuntimeRedis();
    const initialStatus = lookup.status;
    if (resolved.agent?.status === "DRAFT" && !resolved.agent.deployedUrl && (!initialStatus || initialStatus.state === "done")) {
      finish();
      return;
    }
    if (initialStatus?.state === "running") {
      sub = redis.duplicate();
      sub.on("message", (_channel, raw) => {
        if (closed) return;
        try {
          const event = JSON.parse(raw) as { id?: number; data?: Record<string, unknown> };
          if (typeof event.id === "number" && event.data) {
            writeEvent(event.id, event.data);
            if (event.data.deployed || event.data.error || event.data.cancelled === true || event.data.phase === "cancelled") {
              finish();
            }
          }
        } catch {
          /* ignore malformed deploy pubsub frame */
        }
      });
      await sub.subscribe(deployChannelKey(resources, streamId));
    }
    const entries = await redis.xrange(deployStreamKey(resources, streamId), "-", "+");
    for (const [, fields] of entries) {
      const idIndex = fields.indexOf("id");
      const dataIndex = fields.indexOf("data");
      if (idIndex < 0 || dataIndex < 0) continue;
      const eventId = Number(fields[idIndex + 1]);
      if (!Number.isFinite(eventId)) continue;
      try {
        writeEvent(eventId, JSON.parse(fields[dataIndex + 1] ?? "{}") as Record<string, unknown>);
      } catch {
        /* ignore malformed deploy frame */
      }
    }

    const status = await readDeployState(resources, streamId);
    if (!status || status.state !== "running") {
      finish();
      return;
    }
  })().catch((err) => {
    if (closed) return;
    out.push(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n\n`);
    finish();
  });

  out.on("close", () => {
    closed = true;
    clearInterval(heartbeat);
    if (sub) sub.disconnect();
  });
  return { stream: out, headers: sseHeaders() };
}
