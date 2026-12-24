import { loadStudioLimits } from "@/config/limits";
import { type StudioSnapshotResources } from "./resources";

export async function storeSourceSnapshot(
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
