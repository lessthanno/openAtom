import type { AuthUser } from "@/common/guards/auth.guard";
import { loadStudioLimits } from "@/config/limits";
import { type StudioSnapshotResources } from "./resources";

export function versionLabel(revision: number | null, fallback: number) {
  return `v${revision ?? fallback}`;
}

export async function versions(resources: StudioSnapshotResources, id: string, opts: { user?: AuthUser } = {}) {
  const { agent, buildSessionId } = await resources.refs.resolveOwnedAppRef(id, opts.user);
  const whereOr = [...(buildSessionId ? [{ buildSessionId }] : []), ...(agent?.id ? [{ agentId: agent.id }] : [])];
  if (whereOr.length === 0) return { versions: [] };
  const snapshots = await resources.prisma.appSnapshot.findMany({
    where: { OR: whereOr },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    select: { id: true, note: true, summary: true, sourceRevision: true, createdAt: true, archiveSize: true },
  });
  const liveId = agent?.deployedUrl ? snapshots.find((snapshot) => snapshot.note?.startsWith("published @"))?.id : undefined;
  return {
    versions: snapshots.map((snapshot, index) => ({
      id: snapshot.id,
      label: versionLabel(snapshot.sourceRevision, snapshots.length - index),
      turnId: snapshot.note?.match(/\|turn=([\w-]+)$/)?.[1] ?? null,
      createdAt: snapshot.createdAt.toISOString(),
      kind: snapshot.note?.startsWith("published @") ? "published" : snapshot.note?.startsWith("restored @") ? "restored" : "draft",
      summary: snapshot.summary,
      isCurrent: index === 0,
      isLive: snapshot.id === liveId,
      archiveSize: snapshot.archiveSize,
    })),
  };
}

/** Numbers versions from a counter so labels stay stable after old drafts are pruned. */
export async function appendVersion(
  resources: StudioSnapshotResources,
  data: {
    agentId: string | null;
    buildSessionId: string | null;
    archive: Uint8Array;
    archiveSize: number;
    note: string;
    summary: string | null;
  }
): Promise<{ id: string; sourceRevision: number | null }> {
  return resources.prisma.$transaction(async (tx) => {
    const counter = data.buildSessionId
      ? await tx.buildSession.update({
          where: { id: data.buildSessionId },
          data: { sourceRevisionCounter: { increment: 1 } },
          select: { sourceRevisionCounter: true },
        })
      : null;
    return tx.appSnapshot.create({
      data: {
        ...(data.agentId ? { agentId: data.agentId } : {}),
        ...(data.buildSessionId ? { buildSessionId: data.buildSessionId } : {}),
        archive: new Uint8Array(data.archive),
        archiveSize: data.archiveSize,
        note: data.note,
        summary: data.summary?.replace(/\s+/g, " ").trim().slice(0, 160) || null,
        sourceRevision: counter?.sourceRevisionCounter ?? null,
      },
      select: { id: true, sourceRevision: true },
    });
  });
}

/** Restoring never rewrites history: the old source becomes the newest version. */
export async function appendRestoredVersion(
  resources: StudioSnapshotResources,
  buildSessionId: string,
  versionId: string
): Promise<{ id: string; sourceRevision: number | null }> {
  const source = await resources.prisma.appSnapshot.findFirstOrThrow({
    where: { id: versionId, buildSessionId },
    select: { agentId: true, archive: true, archiveSize: true, sourceRevision: true, summary: true },
  });
  const version = await appendVersion(resources, {
    agentId: source.agentId,
    buildSessionId,
    archive: source.archive,
    archiveSize: source.archiveSize,
    note: `restored @ ${new Date().toISOString()}`,
    summary: source.sourceRevision ? `Restored from v${source.sourceRevision}` : "Restored from an earlier version",
  });
  await pruneOlderDraftSnapshots(resources, { buildSessionId, agentId: source.agentId });
  return version;
}

/** Keep the newest drafts so earlier versions stay restorable; published snapshots are never pruned. */
export async function pruneOlderDraftSnapshots(
  resources: StudioSnapshotResources,
  args: { buildSessionId: string | null; agentId: string | null }
): Promise<void> {
  const owner = args.buildSessionId ? { buildSessionId: args.buildSessionId } : { agentId: args.agentId };
  try {
    const stale = await resources.prisma.appSnapshot.findMany({
      where: { ...owner, OR: [{ note: { startsWith: "draft @" } }, { note: { startsWith: "restored @" } }], agentVersions: { none: {} } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: loadStudioLimits().draftSnapshotsPerSession,
      select: { id: true },
    });
    if (stale.length > 0) await resources.prisma.appSnapshot.deleteMany({ where: { id: { in: stale.map((snapshot) => snapshot.id) } } });
  } catch (err) {
    resources.log.warn({ err, ...args }, "failed to prune older draft app snapshots");
  }
}
