import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { type SessionRecord } from "@/lib/e2b-sessions";
import { type AgentRuntimeState } from "@atoms-demo/harness";
import { Injectable } from "@nestjs/common";
import { Sandbox } from "e2b";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { StudioPreviewRuntimeService } from "./studio-preview-runtime.service";
import { StudioRefService } from "./studio-ref.service";
import { type StudioSnapshotResources } from "./snapshots/resources";
import { versions, appendRestoredVersion } from "./snapshots/versions";
import { snapshotRestoreRefs, restoreSandboxFromCandidates, isDefaultWebScaffold, rebuildTurnSandboxFromDurableSource } from "./snapshots/restore-candidates";
import { archiveAndPersistApp } from "./snapshots/save-source";
import { restoreSandboxFromSid } from "./snapshots/restore-source";
import { loadPersistedStudioResumeData } from "./snapshots/resume-context";

@Injectable()
export class StudioSnapshotService {
  private readonly snapshotsResources: StudioSnapshotResources;
  constructor(
    prisma: PrismaService,
    refs: StudioRefService,
    runtime: StudioPreviewRuntimeService,
    @InjectPinoLogger(StudioSnapshotService.name)
    log: PinoLogger
  ) {
    this.snapshotsResources = { prisma, refs, runtime, log };
  }
  async versions(id: string, opts: { user?: AuthUser } = {}) {
    return versions(this.snapshotsResources, id, opts);
  }

  public snapshotRestoreRefs(requestRef: string | null | undefined, session: SessionRecord): string[] {
    return snapshotRestoreRefs(this.snapshotsResources, requestRef, session);
  }

  public async restoreSandboxFromCandidates(
    sandbox: Sandbox,
    refs: string[],
    session: SessionRecord,
    ownerUserId?: string | null
  ): Promise<{
    restored: boolean;
    reason?: string;
    appName?: string;
    appDescription?: string;
    agentId?: string;
    restoredFrom?: string;
  }> {
    return restoreSandboxFromCandidates(this.snapshotsResources, sandbox, refs, session, ownerUserId);
  }

  public async isDefaultWebScaffold(sandbox: Sandbox, workDir = "/home/user/app"): Promise<boolean> {
    return isDefaultWebScaffold(this.snapshotsResources, sandbox, workDir);
  }

  public async archiveAndPersistApp(
    sandbox: Sandbox,
    session: SessionRecord,
    opts: {
      flyAppName?: string;
      deployedUrl?: string;
      status?: "DRAFT" | "PUBLISHED";
      name?: string;
      description?: string;
      userId?: string;
      buildSessionId?: string | null;
      existingAgentId?: string | null;
      /** The request that produced this version. */
      summary?: string;
      turnId?: string;
    } = {}
  ): Promise<{
    agentId: string;
    snapshotId: string;
    sourceRevision: number | null;
    contentHash: string;
    size: number;
    name: string;
    description: string;
  }> {
    return archiveAndPersistApp(this.snapshotsResources, sandbox, session, opts);
  }

  async appendRestoredVersion(buildSessionId: string, versionId: string): Promise<{ id: string; sourceRevision: number | null }> {
    return appendRestoredVersion(this.snapshotsResources, buildSessionId, versionId);
  }

  public async rebuildTurnSandboxFromDurableSource(input: {
    createSandbox: () => Promise<Sandbox | null>;
    session: SessionRecord;
    restoreRef: string;
    userId?: string | null;
    isCancellationRequested: () => Promise<boolean>;
  }): Promise<{ sandbox: Sandbox; agentId?: string; appName?: string; appDescription?: string } | { cancelled: true } | { failed: string }> {
    return rebuildTurnSandboxFromDurableSource(this.snapshotsResources, input);
  }

  public async restoreSandboxFromSid(
    sandbox: Sandbox,
    agentRef: string,
    session?: SessionRecord,
    ownerUserId?: string | null,
    onPhase?: (phase: string) => void
  ): Promise<{
    restored: boolean;
    reason?: string;
    appName?: string;
    appDescription?: string;
    agentId?: string;
  }> {
    return restoreSandboxFromSid(this.snapshotsResources, sandbox, agentRef, session, ownerUserId, onPhase);
  }

  public async loadPersistedStudioResumeData(sessionRef: string): Promise<{ prompt: string | null; runtimeState: AgentRuntimeState | null }> {
    return loadPersistedStudioResumeData(this.snapshotsResources, sessionRef);
  }
}
