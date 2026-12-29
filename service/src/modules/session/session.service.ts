import { projectCovers } from "@/lib/project-cover";
import { recoverVerifiedTurns } from "./recover-verified-turns";
import { meaningfulProjectName } from "@/modules/app/studio-project-title";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { assertProjectDeletionAllowed, projectDeletionProtected } from "@/common/project-deletion";
import type { AuthUser } from "@/common/guards/auth.guard";
import { rewriteFlyDevUrl } from "@/lib/app-runtime";
import { getSession as getRuntimeSession } from "@/lib/e2b-sessions";
import { getTurnStatusEnvelope } from "@/lib/session-events";
import { loadStudioLimits } from "@/config/limits";
import { SessionHistoryConflictError, SessionRepository } from "./session.repository";
import {
  stringField,
  compactRuntimeStateForSave,
  normalizeHistoryForSave,
  normalizeBuiltAgentForSave,
  extractPublishedAgentUrl,
  isStablePublishedUrl,
  isE2bPreviewUrl,
  isRuntimeOnlyBuiltAgent,
  isSessionPayloadTooLarge,
} from "./session-persistence";
import { type DecisionAnswer, saveDecisionAnswer } from "./answer-decision";

const STUDIO_SID_RE = /^[a-z0-9]{12}$/;

const STUDIO_SID_CREATE_ATTEMPTS = 8;

@Injectable()
export class SessionService {
  private readonly limits = loadStudioLimits();

  constructor(private readonly repo: SessionRepository) {}

  private createStudioSid(): string {
    return randomBytes(6).toString("hex");
  }

  private normalizeRequestedSid(value: string | null | undefined): string | null {
    const sid = stringField(value);
    if (!sid) return null;
    if (!STUDIO_SID_RE.test(sid)) {
      throw new BadRequestException({
        code: "INVALID_SESSION_ID",
        message: "Invalid app session id.",
      });
    }
    return sid;
  }

  private async assertCanCreateBuildSession(user: AuthUser): Promise<void> {
    if (!this.limits.generationLimitsEnabled) return;
    const current = await this.repo.countActiveAppSlotsForUser(user.id);
    const limit = this.limits.sessionsPerVisitor;
    if (current < limit) return;
    throw new BadRequestException({
      code: "SESSION_LIMIT_REACHED",
      message: `You can keep at most ${limit} projects. Delete one before creating another.`,
      limit,
      current,
    });
  }

  async create(
    user: AuthUser,
    body: {
      buildType?: "agent" | "app";
      sid?: string;
      message?: string;
      restoreFromSid?: string;
      mode?: "plan" | "orchestrate";
    }
  ) {
    const requestedSid = this.normalizeRequestedSid(body.sid);
    const buildType = body.buildType === "agent" ? "agent" : "app";
    const message = stringField(body.message);
    const history = message ? [{ role: "user", content: message }] : [];
    const title = message.slice(0, 100) || (buildType === "app" ? "New web chat" : "New chat");
    const mode: "plan" | "orchestrate" = body.mode === "plan" ? "plan" : "orchestrate";
    const runtimeState = { version: 1, lastEventId: 0, mode };

    if (requestedSid) {
      const existing = await this.repo.findById(requestedSid);
      if (existing && existing.userId !== user.id) {
        throw new ForbiddenException({
          code: "FORBIDDEN",
          message: "Forbidden",
        });
      }
      if (!existing) await this.assertCanCreateBuildSession(user);
      const session = await this.repo.upsert(
        requestedSid,
        user.id,
        {
          buildType,
          history,
          title,
          ...(buildType === "app" || existing?.buildType === "app" ? {} : { runtimeSessionId: null }),
          runtimeState,
          builtAgentId: null,
          builtAgentSlug: null,
          builtAgentName: null,
          builtAgentDesc: null,
          builtAgentUrl: null,
        },
        existing?.historyRevision ?? 0
      );
      return { session: { id: session.id, buildType: session.buildType, title: session.title, historyRevision: session.historyRevision } };
    }

    await this.assertCanCreateBuildSession(user);
    for (let attempt = 0; attempt < STUDIO_SID_CREATE_ATTEMPTS; attempt += 1) {
      const sid = this.createStudioSid();
      const existing = await this.repo.findById(sid);
      if (existing) continue;
      const session = await this.repo.upsert(
        sid,
        user.id,
        {
          buildType,
          history,
          title,
          runtimeSessionId: null,
          runtimeState,
          builtAgentId: null,
          builtAgentSlug: null,
          builtAgentName: null,
          builtAgentDesc: null,
          builtAgentUrl: null,
        },
        0
      );
      return { session: { id: session.id, buildType: session.buildType, title: session.title, historyRevision: session.historyRevision } };
    }

    throw new BadRequestException({
      code: "SESSION_CREATE_FAILED",
      message: "Could not create an app session. Please try again.",
    });
  }

  async list(user: AuthUser, covers = false) {
    const rows = await this.repo.listForUser(user.id, covers ? null : 20, covers);

    const builtIds = rows.map((r) => r.builtAgentId).filter((id): id is string => typeof id === "string" && id.length > 0);

    const [agents, images] = await Promise.all([
      this.repo.findAgentsByIds(builtIds, user.id),
      covers ? projectCovers(user.id, rows) : new Map<string, string>(),
    ]);
    const agentMap = new Map<
      string,
      {
        name?: string;
        productType: string;
        status: string;
        deployedUrl?: string | null;
        buildSessionId?: string | null;
        icon: string;
      }
    >();
    for (const a of agents) {
      agentMap.set(a.id, {
        name: a.name,
        productType: a.productType,
        status: a.status,
        deployedUrl: a.deployedUrl,
        buildSessionId: a.buildSessionId,
        icon: a.icon ?? "",
      });
    }

    const protectedProjects = projectDeletionProtected(user);
    const sessions = rows.map((r) => {
      const linked = r.builtAgentId ? agentMap.get(r.builtAgentId) : undefined;
      const asset = linked?.buildSessionId && linked.buildSessionId !== r.id ? undefined : linked;
      // The deployment record is authoritative; never infer publication
      // from an editor-supplied preview URL or an old cached session URL.
      const release = r.publishedAgent ? (r.publishedAgent.creatorId === user.id ? r.publishedAgent : undefined) : asset;
      const hasBuiltArtifact = Boolean(r.builtAgentId || r.builtAgentName || r.builtAgentUrl);
      const productType = asset ? "web" : r.buildType === "app" ? "web" : "agent";
      return {
        id: r.id,
        ...(protectedProjects ? { deletionProtected: true } : {}),
        buildType: r.buildType,
        status: hasBuiltArtifact ? "built" : "draft",
        productType,
        hasBuiltAsset: hasBuiltArtifact,
        published: release?.status === "PUBLISHED" && isStablePublishedUrl(stringField(release.deployedUrl)),
        coverUrl: images.get(r.id) ?? null,
        builtAgentId: r.builtAgentId ?? null,
        builtAgentSlug: r.builtAgentSlug ?? null,
        builtAgentName: meaningfulProjectName(r.builtAgentName, asset?.name) ?? null,
        builtAgentIcon: asset?.icon ?? null,
        title: r.title,
        updatedAt: r.updatedAt,
      };
    });

    return { sessions };
  }

  // Rechecking a tab must not touch recents, load history or resume its runtime.
  async checkAccess(user: AuthUser, sid: string) {
    const row = await this.repo.findIdentity(sid);
    if (row && row.userId !== user.id) throw new ForbiddenException();
    return { session: row ? { id: row.id } : null };
  }

  async get(user: AuthUser, sid: string) {
    const byId = await this.repo.findById(sid);
    if (byId && byId.userId !== user.id) {
      throw new ForbiddenException({
        code: "FORBIDDEN",
        message: "Forbidden",
      });
    }
    const session = byId ?? (await this.repo.findByRuntimeSessionId(sid, user.id));
    if (!session) return { session: null };
    // Recents are sid-centric and should reflect "latest opened", not only
    // "latest autosaved". Opening a user's own Studio session touches
    // updatedAt, which is already the list ordering key for GET /api/session.
    await this.repo.touchOpened(session.id, user.id);
    // BuildSession-main-line: Phase-3 writes set Agent.buildSessionId at publish
    // time, so `publishedAgent` is the canonical join. Phase-2 backfill seeded
    // historical rows. Falls back to a one-shot Agent lookup for legacy data
    // that never made it through either path (no BuildSession-main-line link).
    const publishedAgent = byId?.publishedAgent?.creatorId === user.id ? byId.publishedAgent : null;
    const agent = publishedAgent ?? (session.builtAgentId ? await this.repo.findAgentById(session.builtAgentId, user.id) : null);
    const normalizedAgent = agent
      ? {
          ...(agent as Record<string, unknown>),
          deployedUrl: rewriteFlyDevUrl((agent as { deployedUrl?: string | null }).deployedUrl ?? null, null, process.env.FLY_PUBLIC_APPS_DOMAIN),
        }
      : null;
    const runtimeSessionId = session.buildType === "app" ? session.runtimeSessionId?.trim() || null : null;
    const [runtimeSession, turnStatus] = runtimeSessionId
      ? await Promise.all([getRuntimeSession(runtimeSessionId), getTurnStatusEnvelope(runtimeSessionId).catch(() => null)])
      : [null, null];
    if (runtimeSession && ((runtimeSession.userId && runtimeSession.userId !== user.id) ||
      (runtimeSession.buildSessionId && runtimeSession.buildSessionId !== session.id))) {
      throw new ForbiddenException();
    }
    // A completed app build can have a durable AppSnapshot even when Agent
    // metadata was never published. Preview recovery is BuildSession-driven,
    // so expose that fact instead of forcing the web client to infer it from
    // builtAgentId or an expired runtime id.
    const hasRestorableSnapshot = session.buildType === "app" ? await this.repo.hasRestorableAppSource(session.id, agent?.id) : false;

    return {
      session: {
        ...session,
        publishedAgent,
        runtimeSessionId,
        history: await recoverVerifiedTurns(session.history, (ids) => this.repo.deliveredTurns(session.id, ids)),
        agent: normalizedAgent,
        ...(session.buildType === "app" && normalizedAgent ? { builtAgentUrl: normalizedAgent.deployedUrl } : {}),
        hasRestorableSnapshot,
        runtimeSession: {
          id: runtimeSessionId,
          state: runtimeSession?.state ?? (turnStatus?.activeTurn ? "active" : "saved"),
          previewUrl: runtimeSession?.previewUrl ?? null,
          turnCount: runtimeSession?.turnCount ?? null,
          activeTurn: turnStatus?.activeTurn ?? false,
          activeTurnId: turnStatus?.activeTurnId ?? null,
          activeTurnStartedAt: turnStatus?.activeTurnStartedAt ?? null,
          cancelling: turnStatus?.cancelling ?? false,
          cancellingTurnId: turnStatus?.cancellingTurnId ?? null,
        },
      },
    };
  }

  async upsert(
    user: AuthUser,
    sid: string,
    body: {
      buildType?: string;
      runtimeSessionId?: string | null;
      runtimeState?: Record<string, unknown> | null;
      history?: unknown;
      historyRevision?: number;
      builtAgent?: unknown;
    }
  ) {
    const buildType: "agent" | "app" = body.buildType === "agent" ? "agent" : "app";
    const runtimeState = compactRuntimeStateForSave(body.runtimeState && typeof body.runtimeState === "object" ? body.runtimeState : null);
    const history = normalizeHistoryForSave(body.history);
    const builtAgent = normalizeBuiltAgentForSave(body.builtAgent);

    // Sticky guard: an autosave PUT that omits `builtAgent` (or sends null)
    // must NOT wipe previously-persisted built-agent fields. Re-read the row
    // and keep the existing values when the request didn't bring fresh ones.
    // Without this, a page-reload before chat state rehydrated would write
    // 5× null and orphan the AppSnapshot/Agent already produced by build.
    const existing = await this.repo.findById(sid);
    if (existing && existing.userId !== user.id) throw new ForbiddenException();
    if (!existing) this.normalizeRequestedSid(sid);
    let stickyBuiltAgent = builtAgent ?? null;
    if (!stickyBuiltAgent) {
      if (existing && existing.userId === user.id && existing.builtAgentId) {
        stickyBuiltAgent = {
          id: existing.builtAgentId,
          slug: existing.builtAgentSlug ?? "",
          name: existing.builtAgentName ?? "",
          description: existing.builtAgentDesc ?? "",
          url: existing.builtAgentUrl ?? "",
        };
      }
    }
    if (stickyBuiltAgent && existing && existing.userId === user.id) {
      const rawAgentPublishedUrl = extractPublishedAgentUrl(existing.publishedAgent?.creatorId === user.id ? existing.publishedAgent : null);
      const existingPublishedUrl = isStablePublishedUrl(existing.builtAgentUrl ?? "") ? (existing.builtAgentUrl ?? "") : "";
      const agentPublishedUrl = isStablePublishedUrl(rawAgentPublishedUrl) ? rawAgentPublishedUrl : "";
      const durablePublishedUrl = agentPublishedUrl || existingPublishedUrl;
      if (durablePublishedUrl && (!stickyBuiltAgent.url || isE2bPreviewUrl(stickyBuiltAgent.url))) {
        stickyBuiltAgent = {
          ...stickyBuiltAgent,
          url: durablePublishedUrl,
        };
      }
    }
    if (stickyBuiltAgent && isRuntimeOnlyBuiltAgent(stickyBuiltAgent.id, stickyBuiltAgent.url)) {
      stickyBuiltAgent = null;
    }

    // Concurrent-session cap. Only enforced on NEW rows — saving / updating
    // an existing session (autosave, history append, runtimeState refresh)
    // must not be blocked even if the user is at the cap.
    if (!existing) {
      // Studio creates projects by POST. An old editor PUT can only update one.
      if (buildType === "app") throw new NotFoundException("Project no longer available");
      await this.assertCanCreateBuildSession(user);
    }

    const firstUserMsg = history.find((m) => m.role === "user")?.content?.trim() ?? "";
    const defaultTitle = buildType === "app" ? "New web chat" : "New chat";
    const owned = existing?.userId === user.id ? existing : null;
    const title = meaningfulProjectName(owned?.builtAgentName, stickyBuiltAgent?.name, owned?.title, firstUserMsg.slice(0, 100)) ?? defaultTitle;
    if (stickyBuiltAgent && !meaningfulProjectName(stickyBuiltAgent.name)) stickyBuiltAgent = { ...stickyBuiltAgent, name: title };

    const expectedHistoryRevision = body.historyRevision ?? existing?.historyRevision ?? 0;
    let session;
    try {
      session = await this.repo.upsert(
        sid,
        user.id,
        {
          buildType,
          history: history as unknown,
          title,
          // Runtime ownership belongs to build/restore, never to an editor PUT.
          runtimeState,
          builtAgentId: stickyBuiltAgent?.id ?? null,
          builtAgentSlug: stickyBuiltAgent?.slug ?? null,
          builtAgentName: stickyBuiltAgent?.name ?? null,
          builtAgentDesc: stickyBuiltAgent?.description ?? null,
          // Stale tabs must not republish a removed URL or erase a newer release.
          ...(buildType === "app" || existing?.buildType === "app" ? {} : { builtAgentUrl: stickyBuiltAgent?.url ?? null }),
        },
        expectedHistoryRevision,
        buildType !== "app"
      );
    } catch (error) {
      if (error instanceof SessionHistoryConflictError) {
        throw new ConflictException({
          code: error.code,
          message: "Session history changed. Reload before saving again.",
          details: {
            expectedHistoryRevision: error.expectedHistoryRevision,
            actualHistoryRevision: error.actualHistoryRevision,
          },
        });
      }
      if (isSessionPayloadTooLarge(error)) {
        throw new PayloadTooLargeException({
          code: "SESSION_TOO_LARGE",
          message: "Session snapshot is too large to save.",
        });
      }
      throw error;
    }

    return { session };
  }

  async remove(user: AuthUser, sid: string) {
    assertProjectDeletionAllowed(user);
    const existing = await this.repo.findById(sid);
    if (!existing) return { ok: true };
    if (existing.userId !== user.id) {
      throw new ForbiddenException({
        code: "FORBIDDEN",
        message: "Forbidden",
      });
    }
    await this.repo.delete(sid, user.id);
    return { ok: true };
  }

  async answerDecision(user: AuthUser, sid: string, body: DecisionAnswer) {
    return saveDecisionAnswer(this.repo, user, sid, body);
  }
}
