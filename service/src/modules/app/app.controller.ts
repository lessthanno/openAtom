import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Inject, Param, Post, Query, Req, Res, StreamableFile } from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiProduces, ApiTags } from "@nestjs/swagger";
import type { FastifyReply, FastifyRequest } from "fastify";
import { StudioPreviewService } from "./studio-preview.service";
import { StudioReportService } from "./studio-report.service";
import { StudioPublishService } from "./studio-publish.service";

import { CurrentUser } from "@/common/decorators/current-user.decorator";
import type { AuthUser } from "@/common/guards/auth.guard";
import { AppBuildService } from "./app.service";
import { BuildAppDto, RestoreAppRuntimeDto } from "./dto";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { turnFile } from "./snapshots/turn-file";
import { exportSource } from "./snapshots/export-source";

@ApiTags("app")
@ApiBearerAuth()
@Controller("app")
export class AppBuildController {
  @Inject(PrismaService) private readonly prisma!: PrismaService;

  constructor(
    private readonly service: AppBuildService,
    private readonly preview: StudioPreviewService,
    private readonly publish: StudioPublishService,
    private readonly reports: StudioReportService
  ) {}

  /** POST /api/app/list */
  @Post("list")
  @HttpCode(200)
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user);
  }

  /** POST /api/app/build — SSE */
  @Post("build")
  @HttpCode(200)
  async build(@CurrentUser() user: AuthUser, @Body() body: BuildAppDto, @Res({ passthrough: false }) res: FastifyReply) {
    const { stream, headers } = await this.service.buildSse(body, { userId: user.id });
    return this.pipeSse(res, stream, headers);
  }

  /** POST /api/app/:id/status */
  @Post(":id/status")
  @HttpCode(200)
  status(@CurrentUser() user: AuthUser, @Param("id") id: string, @Headers("x-studio-preview") preview?: string) {
    return this.preview.status(id, { user, editorPreview: preview === "open" });
  }

  @Post(":id/preview-data")
  @HttpCode(200)
  savePreviewData(@CurrentUser() user: AuthUser, @Param("id") id: string,
    @Body() body: { runtimeSessionId?: string; previewUrl?: string }) {
    return this.preview.syncData(id, user, body);
  }

  /**
   * POST /api/app/:id/runtime/restore
   *
   * Preview lifecycle is intentionally separate from build turns. Restoring
   * an E2B sandbox must not call beginTurn(), append chat activity, or publish
   * to the build SSE stream.
   */
  @Post(":id/runtime/restore")
  @HttpCode(200)
  @ApiHeader({
    name: "Accept",
    required: false,
    description: "Use text/event-stream for preview_phase events followed by restore_result or restore_error; otherwise returns JSON.",
  })
  @ApiProduces("application/json", "text/event-stream")
  restoreRuntime(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Body() body: RestoreAppRuntimeDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply
  ) {
    if (req.headers.accept?.includes("text/event-stream")) {
      const { stream, headers } = this.preview.restoreRuntimeSse(id, body, { user });
      res.hijack();
      return this.pipeSse(res, stream, headers);
    }
    return this.preview.restoreRuntime(id, body, { user });
  }

  /** POST /api/app/:id/close */
  @Post(":id/close")
  @HttpCode(200)
  close(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.service.close(id, { user });
  }

  /** DELETE /api/app/:id — delete a Studio app session and its published app. */
  @Delete(":id")
  deleteApp(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.service.deleteApp(id, { user });
  }

  /** POST /api/app/:id/deploy — SSE */
  // Auth REQUIRED — deploy archives the source snapshot + Agent row, same
  // orphan risk as /api/app/build if userId is missing.
  @Post(":id/deploy")
  @HttpCode(200)
  deploy(@CurrentUser() user: AuthUser, @Param("id") id: string, @Res({ passthrough: false }) res: FastifyReply) {
    const { stream, headers } = this.publish.deploySse(id, { user });
    return this.pipeSse(res, stream, headers);
  }

  /** POST /api/app/:id/deploy-cancel */
  @Post(":id/deploy-cancel")
  @HttpCode(200)
  cancelDeploy(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.publish.cancelDeploy(id, { user });
  }

  /** GET /api/app/:id/deploy-status */
  @Get(":id/deploy-status")
  deployStatus(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.publish.deployStatus(id, { user });
  }

  /** GET /api/app/:id/deploy-stream?from=N */
  @Get(":id/deploy-stream")
  deployStream(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Query("from") from: string | undefined,
    @Res({ passthrough: false }) res: FastifyReply
  ) {
    const fromId = from ? parseInt(from, 10) || 0 : 0;
    const { stream, headers } = this.publish.deployStream(id, fromId, { user });
    return this.pipeSse(res, stream, headers);
  }

  /** DELETE /api/app/:id/publish — take a web app offline */
  @Delete(":id/publish")
  unpublish(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.publish.unpublish(id, { user });
  }

  /** POST /api/app/:id/turn-cancel — stop an active build/edit turn */
  @Post(":id/turn-cancel")
  @HttpCode(200)
  cancelTurn(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.service.cancelTurn(id, { user });
  }

  /** GET /api/app/session/:sid/files[?path=...] */
  @Get("session/:sid/files")
  files(@CurrentUser() user: AuthUser, @Param("sid") sid: string, @Query("path") path?: string) {
    return this.preview.sessionFiles(sid, path, { user });
  }

  @Get(":id/turn-file")
  @Header("Cache-Control", "private, no-store")
  turnFile(@CurrentUser() user: AuthUser, @Param("id") id: string, @Query("turnId") turnId: string, @Query("path") path: string) {
    return turnFile(this.prisma, user, id, turnId, path);
  }

  @Get(":id/export")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @ApiProduces("application/gzip")
  async exportSource(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    const archive = await exportSource(this.prisma, user, id);
    return new StreamableFile(archive, { type: "application/gzip", disposition: 'attachment; filename="app-source.tar.gz"', length: archive.length });
  }

  /** GET /api/app/:id/report — how the latest build was checked */
  @Get(":id/report")
  report(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.reports.latest(id, { user });
  }

  /**
   * GET /api/app/:id/stream?from=N — persistent SSE subscription.
   * Replays events with id > from, then streams live events.
   * Survives page refresh: client reconnects with its last seen id.
   */
  @Get(":id/stream")
  stream(@CurrentUser() user: AuthUser, @Param("id") id: string, @Query("from") from: string | undefined, @Res({ passthrough: false }) res: FastifyReply) {
    const fromId = from ? parseInt(from, 10) || 0 : 0;
    const { stream, headers } = this.service.openStream(id, fromId, { user });
    return this.pipeSse(res, stream, headers);
  }

  /**
   * POST /api/app/:id/respond — answer a pending AskUserQuestion.
   * Body: { requestId, answers: Record<string,string> }
   * Service routes the answer to the runner's stdin.
   */
  @Post(":id/respond")
  @HttpCode(200)
  respond(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: { requestId?: string; answers?: Record<string, string>; approved?: boolean }) {
    return this.service.respondToQuestion(id, body, { user });
  }

  // ────────────────────────────────────────────────────────
  private pipeSse(res: FastifyReply, stream: NodeJS.ReadableStream, headers: Record<string, string>) {
    res.raw.writeHead(200, headers);
    let closed = false;
    res.raw.on("close", () => {
      closed = true;
    });
    stream.on("data", (chunk) => {
      if (closed) return;
      try {
        res.raw.write(chunk);
      } catch {
        closed = true;
      }
    });
    stream.on("end", () => {
      if (closed) return;
      try {
        res.raw.end();
      } catch {
        /* client already closed */
      }
    });
    stream.on("error", (err) => {
      try {
        if (!closed) {
          res.raw.write(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n\n`);
        }
      } catch {
        /* ignore */
      }
      try {
        if (!closed) res.raw.end();
      } catch {
        /* ignore */
      }
    });
    return res;
  }
}
