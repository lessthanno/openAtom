import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@/db";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { prepareStudioCheckpointRecovery } from "@/modules/app/studio-checkpoint-recovery";

export class SessionHistoryConflictError extends Error {
  readonly code = "SESSION_HISTORY_CONFLICT";

  constructor(
    readonly expectedHistoryRevision: number,
    readonly actualHistoryRevision: number | null
  ) {
    super("Session history changed while it was being saved");
    this.name = "SessionHistoryConflictError";
  }
}

@Injectable()
export class SessionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async deliveredTurns(buildSessionId: string, turnIds: string[]) {
    const rows = await this.prisma.studioBuildEvent.findMany({
      where: {
        executionId: { in: turnIds.map((turnId) => `studio:${buildSessionId}:${turnId}`) },
        execution: { buildSessionId, status: "DELIVERED" },
        type: "turn_completed",
      },
      select: { payload: true },
    });
    return rows.map(({ payload }) => payload);
  }

  listForUser(userId: string, take: number | null = 20, covers = false) {
    return this.prisma.buildSession.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      ...(take === null ? {} : { take }),
      select: {
        id: true,
        buildType: true,
        title: true,
        builtAgentId: true,
        builtAgentSlug: true,
        builtAgentName: true,
        builtAgentUrl: true,
        publishedAgent: { select: { creatorId: true, status: true, deployedUrl: true } },
        appSnapshots: covers ? {
          where: { note: { startsWith: "draft @" } },
          orderBy: { sourceRevision: "desc" },
          take: 1,
          select: { id: true, cover: { select: { jpeg: true } } },
        } : false,
        updatedAt: true,
      },
    });
  }

  countForUser(userId: string, buildType?: string) {
    return this.prisma.buildSession.count({
      where: {
        userId,
        ...(buildType ? { buildType } : {}),
      },
    });
  }

  async countActiveAppSlotsForUser(userId: string) {
    return this.prisma.buildSession.count({
      where: {
        userId,
        buildType: "app",
      },
    });
  }

  findAgentsByIds(ids: string[], userId: string) {
    if (!ids.length) return Promise.resolve([] as any[]);
    return this.prisma.agent.findMany({
      where: { id: { in: ids }, creatorId: userId },
      select: {
        id: true,
        buildSessionId: true,
        deployedUrl: true,
        name: true,
        productType: true,
        status: true,
        icon: true,
      },
    });
  }

  findIdentity(id: string) {
    return this.prisma.buildSession.findUnique({ where: { id }, select: { id: true, userId: true } });
  }

  findById(id: string) {
    return this.prisma.buildSession.findUnique({
      where: { id },
      include: {
        publishedAgent: {
          select: {
            creatorId: true,
            id: true,
            sid: true,
            slug: true,
            name: true,
            description: true,
            deployedUrl: true,
          },
        },
      },
    });
  }

  findAgentById(idOrSid: string, userId: string) {
    return this.prisma.agent.findFirst({
      where: { creatorId: userId, OR: [{ id: idOrSid }, { sid: idOrSid }] },
      select: {
        id: true,
        sid: true,
        slug: true,
        name: true,
        description: true,
        deployedUrl: true,
      },
    });
  }

  findByRuntimeSessionId(runtimeSessionId: string, userId: string) {
    return this.prisma.buildSession.findFirst({
      where: { runtimeSessionId, userId, buildType: "app" },
      orderBy: { updatedAt: "desc" },
    });
  }

  async hasRestorableAppSource(buildSessionId: string, builtAgentId?: string | null) {
    const count = await this.prisma.appSnapshot.count({
      where: {
        OR: [
          { buildSessionId },
          ...(builtAgentId
            ? [
                {
                  agentId: builtAgentId,
                },
              ]
            : []),
        ],
      },
    });
    if (count > 0) return true;

    // Cancelled or failed Studio turns persist their bounded after-workspace
    // source in the BuildGraph checkpoint before the legacy AppSnapshot write
    // is reached. Preview restore already accepts that recovery source; expose
    // the same answer to the web client so it does not incorrectly claim that
    // the build is unrecoverable.
    const executions = await this.prisma.studioBuildExecution.findMany({
      where: { buildSessionId },
      select: { checkpoint: true },
      orderBy: { updatedAt: "desc" },
      take: 5,
    });
    return executions.some((execution) => {
      if (!execution.checkpoint || typeof execution.checkpoint !== "object") return false;
      try {
        const checkpoint = execution.checkpoint as { afterSnapshot?: unknown };
        prepareStudioCheckpointRecovery(checkpoint.afterSnapshot);
        return true;
      } catch {
        return false;
      }
    });
  }

  touchOpened(id: string, userId: string) {
    return this.prisma.buildSession.updateMany({
      where: { id, userId },
      data: { updatedAt: new Date() },
    });
  }

  async upsert(
    id: string,
    userId: string,
    data: {
      buildType: string;
      history: unknown;
      title: string;
      runtimeSessionId?: string | null;
      runtimeState: unknown;
      builtAgentId: string | null;
      builtAgentSlug: string | null;
      builtAgentName: string | null;
      builtAgentDesc: string | null;
      builtAgentUrl?: string | null;
    },
    expectedHistoryRevision = 0,
    allowCreate = true
  ) {
    const updateResult = await this.prisma.buildSession.updateMany({
      where: { id, userId, historyRevision: expectedHistoryRevision },
      data: { ...(data as any), historyRevision: { increment: 1 } },
    });
    if (updateResult.count > 0) {
      return this.prisma.buildSession.findUniqueOrThrow({ where: { id, userId } });
    }

    const existing = await this.prisma.buildSession.findUnique({ where: { id } });
    if (existing) {
      if (existing.userId !== userId) {
        throw new ForbiddenException({ code: "FORBIDDEN", message: "Forbidden" });
      }
      throw new SessionHistoryConflictError(expectedHistoryRevision, existing.historyRevision);
    }
    // A concurrent deletion may have won even after the service read the row.
    if (!allowCreate) throw new NotFoundException("Project no longer available");
    if (expectedHistoryRevision !== 0) {
      throw new SessionHistoryConflictError(expectedHistoryRevision, null);
    }

    try {
      return await this.prisma.buildSession.create({
        data: { id, userId, ...(data as any), historyRevision: 1 },
      });
    } catch (err) {
      if (!err || typeof err !== "object" || (err as { code?: string }).code !== "P2002") {
        throw err;
      }

      const raced = await this.prisma.buildSession.findUnique({ where: { id } });
      if (raced?.userId === userId) {
        throw new SessionHistoryConflictError(expectedHistoryRevision, raced.historyRevision);
      }
      throw new ForbiddenException({
        code: "FORBIDDEN",
        message: "Forbidden",
      });
    }
  }

  delete(id: string, userId: string) {
    return this.prisma.buildSession.deleteMany({ where: { id, userId } });
  }

  saveDecisionAnswer(input: { sessionId: string; decisionId: string; question: string; options: unknown; userChoice: unknown }) {
    return this.prisma.decisionAnswer.create({
      data: {
        sessionId: input.sessionId,
        decisionId: input.decisionId,
        question: input.question,
        options: input.options ?? Prisma.JsonNull,
        userChoice: input.userChoice ?? Prisma.JsonNull,
      },
    });
  }
}
