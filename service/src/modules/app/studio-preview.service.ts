import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { sseStream } from "@/lib/app-runtime";
import { HttpException, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { StudioPreviewRuntimeService } from "./studio-preview-runtime.service";
import { StudioRefService } from "./studio-ref.service";
import { StudioSnapshotService } from "./studio-snapshot.service";
import { RuntimeOwner, sseHeaders } from "./studio-turn-support";
import { type PreviewResources } from "./preview/resources";
import { restoreRuntime } from "./preview/restore-runtime";
import { syncPreviewData } from "./preview/data-sync";
import { status } from "./preview/runtime-status";
import { sessionFiles } from "./preview/source-files";

const PUBLIC_RESTORE_CODE_RE = /^(?:PREVIEW_[A-Z_]+|BUILD_IN_PROGRESS|PUBLISH_IN_PROGRESS)$/;

/** Read side of the workspace: status, preview recovery and source files. */

@Injectable()
export class StudioPreviewService {
  private readonly resources: PreviewResources;
  constructor(
    private readonly prisma: PrismaService,
    configService: ConfigService,
    private readonly refs: StudioRefService,
    private readonly runtime: StudioPreviewRuntimeService,
    private readonly snapshots: StudioSnapshotService,
    @InjectPinoLogger(StudioPreviewService.name)
    log: PinoLogger
  ) {
    this.resources = { prisma, configService, refs, runtime, snapshots, log };
  }

  // ─────────────────────────────────────────────────────────
  // /api/app/:id/runtime/restore
  // ─────────────────────────────────────────────────────────
  /** Request-local progress only; the existing distributed lease still owns recovery. */
  syncData(id: string, user: AuthUser, body: { runtimeSessionId?: string; previewUrl?: string }) {
    return syncPreviewData(this.resources, id, user, body);
  }

  restoreRuntimeSse(id: string, body: { restoreFromSid?: string }, opts: { user: AuthUser }) {
    return this.restoreSse((onPhase) => this.restoreRuntime(id, body, { ...opts, onPhase }));
  }

  private restoreSse(run: (onPhase: (phase: string) => void) => Promise<unknown>) {
    return {
      headers: sseHeaders(),
      stream: sseStream(async (send) => {
        let stage: string | undefined;
        try {
          const data = await run((phase) => {
            stage = phase;
            send({ type: "preview_phase", phase });
          });
          send({ type: "restore_result", status: 200, data });
        } catch (error) {
          // Never stream raw E2B output, provider errors, or exception stacks.
          const status = error instanceof HttpException ? error.getStatus() : 500;
          const response = error instanceof HttpException ? error.getResponse() : null;
          const code = response && typeof response === "object" && "code" in response ? response.code : undefined;
          send({
            type: "restore_error",
            status,
            data: {
              stage,
              code: typeof code === "string" && PUBLIC_RESTORE_CODE_RE.test(code) ? code : "PREVIEW_RESTORE_FAILED",
              message: "The preview environment could not be restored.",
            },
          });
        }
      }),
    };
  }

  async restoreRuntime(
    id: string,
    body: { restoreFromSid?: string },
    opts: { user: AuthUser; onPhase?: (phase: string) => void }
  ): Promise<{
    sessionId: string;
    sandboxId: string;
    previewUrl: string;
    state: "active";
    restoredFromSnapshot: boolean;
    sourceOnly?: boolean;
  }> {
    return restoreRuntime(this.resources, id, body, opts);
  }

  // ─────────────────────────────────────────────────────────
  // /api/app/:id/status
  // ─────────────────────────────────────────────────────────
  async status(id: string, opts: { user?: AuthUser; editorPreview?: boolean } = {}) {
    return status(this.resources, id, opts);
  }

  // ─────────────────────────────────────────────────────────
  // /api/app/session/:sid/files  (list + read)
  // ─────────────────────────────────────────────────────────
  async sessionFiles(sid: string, path?: string, opts: { user?: RuntimeOwner } = {}) {
    return sessionFiles(this.resources, sid, path, opts);
  }
}
