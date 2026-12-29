import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { gcSessions, listSessions } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { BuildQuotaService, type BuildQuotaReservation } from "@/modules/quota/build-quota.service";
import { Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { Readable } from "node:stream";
import type { BuildAppDto } from "./dto";
import { StudioBuildRuntimeService } from "./studio-build-runtime.service";
import { StudioPreviewRuntimeService } from "./studio-preview-runtime.service";
import { StudioPublishService } from "./studio-publish.service";
import { StudioRefService } from "./studio-ref.service";
import { RuntimeOwner } from "./studio-turn-support";
import { StudioTurnService } from "./studio-turn.service";
import { type AppBuildResources } from "./build/resources";
import { startBuildTurn } from "./build/start-turn";
import { close, deleteApp } from "./build/app-removal";
import { cancelTurn } from "./build/cancel-turn";
import { openStream } from "./build/build-stream";

@Injectable()
export class AppBuildService {
  private readonly buildResources: AppBuildResources;
  constructor(
    prisma: PrismaService,
    configService: ConfigService,
    private readonly quota: BuildQuotaService,
    studioBuildRuntime: StudioBuildRuntimeService,
    private readonly refs: StudioRefService,
    runtime: StudioPreviewRuntimeService,
    publish: StudioPublishService,
    private readonly turns: StudioTurnService,
    @InjectPinoLogger(AppBuildService.name)
    log: PinoLogger
  ) {
    this.buildResources = { prisma, configService, quota, studioBuildRuntime, refs, runtime, publish, turns, log };
  }

  // ─────────────────────────────────────────────────────────
  // /api/app/list
  // ─────────────────────────────────────────────────────────
  async list(user?: RuntimeOwner) {
    if (!user?.id) return { sessions: [] };
    await gcSessions();
    const records = (await listSessions(user.id)).filter((s) => s.userId === user.id);
    // A Redis index can outlive an ownership change. Check linked projects
    // in a single query before exposing any preview addresses.
    const ids = records.flatMap((s) => s.buildSessionId ? [s.buildSessionId] : []);
    const rows = ids.length ? await this.buildResources.prisma.buildSession.findMany({
      where: { id: { in: ids }, userId: user.id, buildType: "app" }, select: { id: true },
    }) : [];
    const owned = new Set(rows.map((row) => row.id));
    const sessions = records.filter((s) => !s.buildSessionId || owned.has(s.buildSessionId)).map((s) => ({
      sessionId: s.sessionId,
      sandboxId: s.sandboxId,
      previewUrl: s.previewUrl,
      turnCount: s.turnCount,
      createdAt: s.createdAt,
      lastActiveAt: s.lastActiveAt,
    }));
    return { sessions };
  }

  // ─────────────────────────────────────────────────────────
  // /api/app/build  (SSE, template + Claude)
  // ─────────────────────────────────────────────────────────
  async buildSse(body: BuildAppDto, opts: { userId: string }): Promise<{ stream: Readable; headers: Record<string, string> }> {
    // Reconnects carry no message and cost nothing. A message costs one turn,
    // unless the request ends up attached to a turn that is already running.
    const reservation = body.message?.trim() ? await this.quota.reserve(opts.userId) : null;
    try {
      return await this.startBuildTurn(body, { userId: opts.userId, reservation });
    } finally {
      if (reservation && !reservation.committed) await reservation.refund();
    }
  }
  private async startBuildTurn(
    body: BuildAppDto,
    opts: { userId: string; reservation: BuildQuotaReservation | null }
  ): Promise<{ stream: Readable; headers: Record<string, string> }> {
    return startBuildTurn(this.buildResources, body, opts);
  }

  async close(id: string, opts: { user?: AuthUser } = {}) {
    return close(this.buildResources, id, opts);
  }

  async deleteApp(id: string, opts: { user?: AuthUser } = {}) {
    return deleteApp(this.buildResources, id, opts);
  }

  async cancelTurn(id: string, opts: { user?: AuthUser } = {}) {
    return cancelTurn(this.buildResources, id, opts);
  }

  openStream(sessionId: string, fromId: number, opts: { user?: AuthUser; userId?: string } = {}): { stream: Readable; headers: Record<string, string> } {
    return openStream(this.buildResources, sessionId, fromId, opts);
  }

  /**
   * Route the user's answer to a currently-pending AskUserQuestion inside
   * the sandbox. Writes one JSON line to the runner's stdin.
   */
  async respondToQuestion(
    sessionId: string,
    body: { requestId?: string; answers?: Record<string, string>; approved?: boolean },
    opts: { user?: AuthUser } = {}
  ): Promise<{ ok: boolean; reason?: string }> {
    const runtime = await this.refs.resolveRuntimeSessionRef(sessionId, opts.user);
    if (!runtime.session && !runtime.buildSessionId) {
      throw new NotFoundException({ code: "NOT_FOUND", message: "Session does not exist or has expired" });
    }
    const runtimeSessionId = runtime.sessionId;
    const requestId = (body.requestId || "").trim();
    if (!requestId) return { ok: false, reason: "requestId required" };
    const answerPayload = JSON.stringify({
      requestId,
      answers: body.answers ?? {},
      approved: body.approved ?? true,
    });
    const answerKey = this.turns.builderAnswerKey(runtimeSessionId, requestId);
    await getRuntimeRedis()
      .multi()
      .rpush(answerKey, answerPayload)
      .expire(answerKey, 30 * 60)
      .exec();
    return { ok: true };
  }
}
