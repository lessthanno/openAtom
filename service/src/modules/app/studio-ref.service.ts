import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { getSession, setSessionOwner, type SessionRecord } from "@/lib/e2b-sessions";
import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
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
      where: { id: buildSessionId },
      select: { userId: true },
    });
    if (row && row.userId !== actor.id) this.runtimeForbidden();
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

    const directSession = await getSession(requestedRef).catch(() => null);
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
      if (actor && buildSession.userId !== actor.id) {
        this.runtimeForbidden();
      }
      const runtimeSessionId = buildSession.runtimeSessionId ?? requestedRef;
      const runtimeSession = buildSession.runtimeSessionId ? await getSession(buildSession.runtimeSessionId).catch(() => null) : null;
      if (runtimeSession) {
        await this.assertRuntimeOwner(actor, runtimeSessionId, runtimeSession);
      } else if (!actor) {
        this.runtimeForbidden();
      }
      return {
        requestedRef,
        sessionId: runtimeSessionId,
        session: runtimeSession,
        buildSessionId: buildSession.id,
      };
    }

    return {
      requestedRef,
      sessionId: requestedRef,
      session: null,
      buildSessionId: null,
    };
  }

  public async findRestorableSnapshotId(args: { requestedRef: string; buildSessionId: string | null }): Promise<string | null> {
    const agent = await this.prisma.agent.findFirst({
      where: {
        OR: [{ id: args.requestedRef }, { sid: args.requestedRef }, ...(args.buildSessionId ? [{ buildSessionId: args.buildSessionId }] : [])],
      },
      select: { id: true },
      orderBy: { updatedAt: "desc" },
    });
    const snapshot = await this.prisma.appSnapshot.findFirst({
      where: {
        OR: [
          { id: args.requestedRef },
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
      where: { buildSessionId: args.buildSessionId },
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

    if (session?.userId) {
      if (session.userId === actor.id) return;
      this.runtimeForbidden();
    }

    const refs = Array.from(
      new Set([ref, session?.sessionId, session?.originSid].filter((value): value is string => Boolean(value && value.trim())).map((value) => value.trim()))
    );
    const buildSessionOr = refs.flatMap((value) => [{ id: value }, { runtimeSessionId: value }]);

    if (session?.buildSessionId) {
      buildSessionOr.unshift({ id: session.buildSessionId });
    }

    if (buildSessionOr.length > 0) {
      const ownedBuildSession = await this.prisma.buildSession.findFirst({
        where: { userId: actor.id, OR: buildSessionOr },
        select: { id: true },
        orderBy: { updatedAt: "desc" },
      });
      if (ownedBuildSession) {
        if (session) {
          await setSessionOwner(session.sessionId, {
            userId: actor.id,
            buildSessionId: ownedBuildSession.id,
          }).catch(() => {});
          session.userId = actor.id;
          session.buildSessionId = ownedBuildSession.id;
        }
        return;
      }

      const conflictingBuildSession = await this.prisma.buildSession.findFirst({
        where: { OR: buildSessionOr },
        select: { userId: true },
        orderBy: { updatedAt: "desc" },
      });
      if (conflictingBuildSession) this.runtimeForbidden();
    }

    const agentOr = refs.flatMap((value) => [{ id: value }, { sid: value }]);
    if (agentOr.length > 0) {
      const ownedAgent = await this.prisma.agent.findFirst({
        where: { creatorId: actor.id, OR: agentOr },
        select: { buildSessionId: true },
      });
      if (ownedAgent) {
        if (session) {
          await setSessionOwner(session.sessionId, {
            userId: actor.id,
            buildSessionId: ownedAgent.buildSessionId ?? undefined,
          }).catch(() => {});
          session.userId = actor.id;
          session.buildSessionId = ownedAgent.buildSessionId ?? null;
        }
        return;
      }

      const conflictingAgent = await this.prisma.agent.findFirst({
        where: { OR: agentOr },
        select: { creatorId: true },
      });
      if (conflictingAgent) this.runtimeForbidden();
    }

    this.runtimeForbidden();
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

    const session = await getSession(clean).catch(() => null);
    if (session) {
      await this.assertRuntimeOwner(user, clean, session);
    }

    const buildSession = await this.prisma.buildSession.findFirst({
      where: {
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
    if (buildSession && user && buildSession.userId !== user.id) {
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
    if (agent && user && agent.creatorId !== user.id) {
      throw new ForbiddenException({ code: "FORBIDDEN", message: "Forbidden" });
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
