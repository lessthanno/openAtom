import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { type SseSend } from "@/lib/app-runtime";
import { type SessionRecord } from "@/lib/e2b-sessions";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Sandbox } from "e2b";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { Readable } from "node:stream";
import { StudioPreviewRuntimeService } from "./studio-preview-runtime.service";
import { StudioRefService } from "./studio-ref.service";
import { StudioSnapshotService } from "./studio-snapshot.service";
import { type StudioPublishResources } from "./publish/resources";
import { clearDeployRuntimeKeys } from "./publish/deploy-state";
import { deployStatus, deployStream } from "./publish/deploy-stream";
import { cancelDeploy, unpublish, destroyFlyApp } from "./publish/teardown";
import { deploySse } from "./publish/fly-deployment";
import { runSilentPrebuild } from "./publish/publish-readiness";

@Injectable()
export class StudioPublishService {
  /** Deploys running in this process, so a visitor can cancel the flyctl child. */
  private readonly activeDeploys = new Map<string, AbortController>();

  private readonly publishResources: StudioPublishResources;
  constructor(
    prisma: PrismaService,
    configService: ConfigService,
    refs: StudioRefService,
    runtime: StudioPreviewRuntimeService,
    snapshots: StudioSnapshotService,
    @InjectPinoLogger(StudioPublishService.name)
    log: PinoLogger
  ) {
    this.publishResources = { prisma, configService, refs, runtime, snapshots, log, activeDeploys: this.activeDeploys };
  }

  public async clearDeployRuntimeKeys(ids: Iterable<string | null | undefined>) {
    return clearDeployRuntimeKeys(this.publishResources, ids);
  }

  async deployStatus(id: string, opts: { user?: AuthUser } = {}) {
    return deployStatus(this.publishResources, id, opts);
  }

  deployStream(id: string, fromId: number, opts: { user?: AuthUser } = {}): { stream: Readable; headers: Record<string, string> } {
    return deployStream(this.publishResources, id, fromId, opts);
  }

  async cancelDeploy(id: string, opts: { user?: AuthUser } = {}) {
    return cancelDeploy(this.publishResources, id, opts);
  }

  async unpublish(id: string, opts: { user?: AuthUser } = {}) {
    return unpublish(this.publishResources, id, opts);
  }

  public async destroyFlyApp(flyAppName: string): Promise<{ ok: boolean; skipped?: boolean; status?: number; error?: string }> {
    return destroyFlyApp(this.publishResources, flyAppName);
  }

  deploySse(id: string, opts: { user?: AuthUser } = {}): { stream: Readable; headers: Record<string, string> } {
    return deploySse(this.publishResources, id, opts);
  }

  public async runSilentPrebuild(sandbox: Sandbox, session: SessionRecord, send: SseSend): Promise<void> {
    return runSilentPrebuild(this.publishResources, sandbox, session, send);
  }
}
