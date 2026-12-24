import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { exportVersion, safeDisplayName, versionCode } from "./snapshots/version-export";
import { versionLabel } from "./snapshots/versions";
import { StudioRefService } from "./studio-ref.service";

function missing(): never {
  throw new NotFoundException({ code: "VERSION_NOT_FOUND", message: "Version not available." });
}

function tokenHash(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) missing();
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class VersionAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refs: StudioRefService
  ) {}

  private async owned(id: string, versionId: string, user: AuthUser) {
    if (!user?.id || !id || !versionId) missing();
    const { buildSessionId, agent } = await this.refs.resolveOwnedAppRef(id, user);
    // Scope both the project and the selected revision. Never fall back to a
    // different project's snapshot or to whatever happens to be newest.
    const owners = [
      ...(buildSessionId ? [{ buildSessionId, buildSession: { userId: user.id } }] : []),
      ...(agent ? [{ buildSessionId: null, agentId: agent.id, agent: { creatorId: user.id } }] : []),
    ];
    if (!owners.length) missing();
    const snapshot = await this.prisma.appSnapshot.findFirst({
      where: { id: versionId, OR: owners },
      select: {
        id: true,
        sourceRevision: true,
        archive: true,
        createdAt: true,
        summary: true,
        agent: { select: { name: true } },
        buildSession: { select: { builtAgentName: true, title: true } },
      },
    });
    if (!snapshot) missing();
    const fallback =
      snapshot.sourceRevision === null
        ? await this.prisma.appSnapshot.count({
            where: {
              AND: [{ OR: owners }, { OR: [{ createdAt: { lt: snapshot.createdAt } }, { createdAt: snapshot.createdAt, id: { lte: snapshot.id } }] }],
            },
          })
        : 1;
    // Session titles and snapshot summaries can be raw user requests.
    const display = snapshot.agent?.name?.trim() || snapshot.buildSession?.builtAgentName?.trim();
    const fallbackTitle = snapshot.buildSession?.builtAgentName ? null : snapshot.buildSession?.title;
    const copiedPrompt = display && [snapshot.summary, fallbackTitle].some((value) => value?.trim().startsWith(display));
    const title = safeDisplayName(copiedPrompt ? null : display);
    return { title, label: versionLabel(snapshot.sourceRevision, fallback), archive: snapshot.archive };
  }

  async ownedArchive(id: string, versionId: string, user: AuthUser): Promise<Uint8Array> {
    return exportVersion((await this.owned(id, versionId, user)).archive);
  }

  async code(id: string, versionId: string, user: AuthUser) {
    return versionCode((await this.owned(id, versionId, user)).archive);
  }

  async share(id: string, versionId: string, user: AuthUser) {
    const frozen = await this.owned(id, versionId, user);
    const token = randomBytes(32).toString("hex");
    await this.prisma.versionShare.create({
      data: { tokenHash: tokenHash(token), title: frozen.title, label: frozen.label, archive: new Uint8Array(await exportVersion(frozen.archive)) },
      select: { tokenHash: true },
    });
    return { token };
  }

  async metadata(token: string) {
    const row = await this.prisma.versionShare.findUnique({
      where: { tokenHash: tokenHash(token) },
      select: { title: true, label: true },
    });
    if (!row) missing();
    return { title: row.title, label: row.label, summary: row.title };
  }

  async sharedArchive(token: string): Promise<Uint8Array> {
    const row = await this.prisma.versionShare.findUnique({
      where: { tokenHash: tokenHash(token) },
      select: { archive: true },
    });
    if (!row) missing();
    return new Uint8Array(row.archive);
  }
}
