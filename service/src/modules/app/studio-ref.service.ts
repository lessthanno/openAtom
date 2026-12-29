import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { getSession, setSessionOwner, type SessionRecord } from "@/lib/e2b-sessions";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { prepareStudioCheckpointRecovery } from "./studio-checkpoint-recovery";
import { RuntimeOwner } from "./studio-turn-support";

/** Resolves any studio id to its session and rejects visitors who do not own it. */
@Injectable()
export class StudioRefService {
  constructor(private readonly prisma: PrismaService) {}

  public runtimeForbidden(): never {
    throw new ForbiddenException({
      code: "FORBIDDEN",
      message: "Forbidden",
    });
  }

  public async assertBuildSessionOwner(actor: RuntimeOwner | undefined, buildSessionId: string | null | undefined): Promise<void> {
    if (!buildSessionId) return;
    if (!actor) this.runtimeForbidden();
    const row = await this.prisma.buildSession.findUnique({
      where: { id: buildSessionId, buildType: "app" },
      select: { userId: true },
    });
    if (row?.userId !== actor.id) this.runtimeForbidden();
  }

  public async resolveRuntimeSessionRef(
    ref: string,
    actor?: RuntimeOwner
  ): Promise<{
    requestedRef: string;
    sessionId: string;
    session: SessionRecord | null;
    buildSessionId: string | null;
  }> {
    const requestedRef = ref.trim();
    if (!requestedRef) {
      throw new BadRequestException({ code: "BAD_REQUEST", message: "id is required" });
    }

    if (!actor) this.runtimeForbidden();
    const directSession = await getSession(requestedRef);
    if (directSession) {
      await this.assertRuntimeOwner(actor, requestedRef, directSession);
      return {
        requestedRef,
        sessionId: directSession.sessionId,
        session: directSession,
        buildSessionId: directSession.buildSessionId ?? null,
      };
    }

    const buildSession = await this.prisma.buildSession.findFirst({
      where: {
        buildType: "app",
        OR: [{ id: requestedRef }, { runtimeSessionId: requestedRef }],
      },
      select: {
        id: true,
        userId: true,
        runtimeSessionId: true,
      },
      orderBy: { updatedAt: "desc" },
    });
    if (buildSession) {
      if (buildSession.userId !== actor.id) {
        this.runtimeForbidden();
      }
      const runtimeSessionId = buildSession.runtimeSessionId ?? requestedRef;
      const runtimeSession = buildSession.runtimeSessionId ? await getSession(buildSession.runtimeSessionId) : null;
      if (runtimeSession) {
        await this.assertRuntimeOwner(actor, runtimeSessionId, runtimeSession);
        if (runtimeSession.buildSessionId && runtimeSession.buildSessionId !== buildSession.id) this.runtimeForbidden();
      }
      return {
        requestedRef,
        sessionId: runtimeSessionId,
        session: runtimeSession,
        buildSessionId: buildSession.id,
      };
    }

    // Legacy published apps may predate BuildSession. Unlinked runtime
    // ids must not reach the event log or snapshot lookup on their own.
    const legacy = await this.prisma.agent.findFirst({
      where: { OR: [{ id: requestedRef }, { sid: requestedRef }] },
      select: { creatorId: true, buildSessionId: true },
    });
    if (!legacy) throw new NotFoundException({ code: "APP_RUNTIME_NOT_FOUND", message: "Project not found." });
    if (legacy.creatorId !== actor.id) this.runtimeForbidden();
    await this.assertBuildSessionOwner(actor, legacy.buildSessionId);
    return {
      requestedRef,
      sessionId: requestedRef,
      session: null,
      buildSessionId: legacy.buildSessionId,
    };
  }

  public async findRestorableSnapshotId(args: { requestedRef: string; buildSessionId: string | null }): Promise<string | null> {
    const agent = await this.prisma.agent.findFirst({
      where: args.buildSessionId
        ? { buildSessionId: args.buildSessionId }
        : { OR: [{ id: args.requestedRef }, { sid: args.requestedRef }] },
      select: { id: true },
      orderBy: { updatedAt: "desc" },
    });
    const snapshot = await this.prisma.appSnapshot.findFirst({
      where: {
        OR: [
          ...(args.buildSessionId ? [{ buildSessionId: args.buildSessionId }] : []),
          ...(agent?.id ? [{ agentId: agent.id }] : []),
        ],
      },
      select: { id: true },
      orderBy: { createdAt: "desc" },
    });
    if (snapshot?.id) return snapshot.id;
    if (!args.buildSessionId) return null;
    const executions = await this.prisma.studioBuildExecution.findMany({
      where: { buildSessionId: args.buildSessionId, revision: { gt: 0 } },
      select: { executionId: true, checkpoint: true },
      orderBy: { updatedAt: "desc" },
      take: 5,
    });
    for (const execution of executions) {
      if (!execution.checkpoint || typeof execution.checkpoint !== "object") continue;
      try {
        const checkpoint = execution.checkpoint as { afterSnapshot?: unknown; beforeSnapshot?: unknown };
        prepareStudioCheckpointRecovery(checkpoint.afterSnapshot ?? checkpoint.beforeSnapshot);
        return `checkpoint:${execution.executionId}`;
      } catch {
        // A newer failed attempt may have an incomplete snapshot. Continue to
        // the next bounded execution instead of hiding an older valid source.
      }
    }
    return null;
  }

  public async assertRuntimeOwner(actor: RuntimeOwner | undefined, ref: string, session?: SessionRecord | null): Promise<void> {
    if (!actor) this.runtimeForbidden();

    if (session?.userId && session.userId !== actor.id) this.runtimeForbidden();
    // A canonical project always wins over weak legacy aliases. A runtime
    // without a recorded owner needs a server-side link before adoption.
    if (session?.buildSessionId) {
      await this.assertBuildSessionOwner(actor, session.buildSessionId);
      if (session.userId) return;
    } else if (session?.userId) {
      return;
    }

    const runtimeId = session?.sessionId || ref;
    const project = session?.buildSessionId
      ? { id: session.buildSessionId }
      : await this.prisma.buildSession.findFirst({
          where: { buildType: "app", runtimeSessionId: runtimeId, userId: actor.id },
          select: { id: true },
        });
    let projectId = project?.id;
    if (!project) {
      const agent = await this.prisma.agent.findFirst({
        where: { creatorId: actor.id, sid: runtimeId },
        select: { buildSessionId: true },
      });
      if (!agent) this.runtimeForbidden();
      await this.assertBuildSessionOwner(actor, agent.buildSessionId);
      projectId = agent.buildSessionId ?? undefined;
    }
    if (session) {
      await setSessionOwner(runtimeId, { userId: actor.id, buildSessionId: projectId }).catch(() => {});
      session.userId = actor.id;
      session.buildSessionId = projectId ?? null;
    }
  }

  public async resolveOwnedAppRef(
    ref: string,
    user?: AuthUser
  ): Promise<{
    session: SessionRecord | null;
    buildSessionId: string | null;
    buildSession: {
      id: string;
      runtimeSessionId: string | null;
      builtAgentId: string | null;
      builtAgentUrl: string | null;
    } | null;
    agent: {
      id: string;
      sid: string | null;
      creatorId: string;
      status: string;
      deployedUrl: string | null;
      flyAppName: string | null;
      buildSessionId: string | null;
      version: string;
      publishedAt: Date | null;
    } | null;
  }> {
    const clean = ref.trim();
    if (!clean) {
      throw new BadRequestException({ code: "BAD_REQUEST", message: "id is required" });
    }

    if (!user) this.runtimeForbidden();
    const session = await getSession(clean);
    if (session) {
      await this.assertRuntimeOwner(user, clean, session);
    }

    const buildSession = await this.prisma.buildSession.findFirst({
      where: {
        buildType: "app",
        OR: [{ id: clean }, { runtimeSessionId: clean }, ...(session?.buildSessionId ? [{ id: session.buildSessionId }] : [])],
      },
      select: {
        id: true,
        userId: true,
        builtAgentId: true,
        builtAgentUrl: true,
        runtimeSessionId: true,
      },
      orderBy: { updatedAt: "desc" },
    });
    if (buildSession && buildSession.userId !== user.id) {
      throw new ForbiddenException({ code: "FORBIDDEN", message: "Forbidden" });
    }

    const agentOr: any[] = [{ id: clean }, { sid: clean }];
    if (buildSession?.builtAgentId) agentOr.push({ id: buildSession.builtAgentId });
    if (session?.originSid) agentOr.push({ sid: session.originSid }, { id: session.originSid });

    const agent = await this.prisma.agent.findFirst({
      where: {
        OR: [...agentOr, ...(buildSession?.id ? [{ buildSessionId: buildSession.id }] : [])],
      },
      select: {
        id: true,
        sid: true,
        creatorId: true,
        status: true,
        deployedUrl: true,
        flyAppName: true,
        buildSessionId: true,
        version: true,
        publishedAt: true,
      },
      orderBy: { updatedAt: "desc" },
    });
    if (agent && agent.creatorId !== user.id) {
      throw new ForbiddenException({ code: "FORBIDDEN", message: "Forbidden" });
    }
    if (!session && !buildSession && !agent) throw new NotFoundException("Project not found.");
    if (agent?.buildSessionId && agent.buildSessionId !== buildSession?.id) {
      await this.assertBuildSessionOwner(user, agent.buildSessionId);
    }

    return {
      session,
      buildSessionId: buildSession?.id ?? session?.buildSessionId ?? agent?.buildSessionId ?? null,
      buildSession: buildSession
        ? {
            id: buildSession.id,
            runtimeSessionId: buildSession.runtimeSessionId,
            builtAgentId: buildSession.builtAgentId,
            builtAgentUrl: buildSession.builtAgentUrl,
          }
        : null,
      agent,
    };
  }
}
