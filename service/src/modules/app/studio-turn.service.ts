import { PrismaService } from "@/infra/prisma/prisma.service";
import { Injectable } from "@nestjs/common";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { StudioBuildRuntimeService } from "./studio-build-runtime.service";
import { StudioGateService } from "./studio-gate.service";
import { StudioPreviewRuntimeService } from "./studio-preview-runtime.service";
import { StudioPublishService } from "./studio-publish.service";
import { StudioSnapshotService } from "./studio-snapshot.service";
import { type TurnRequest, createTurnContext } from "./turn/turn-context";
import { timed } from "./turn/verification-proof";
import { openTurnWorkspace } from "./turn/open-workspace";
import { prepareBuildCheckpoint } from "./turn/prepare-checkpoint";
import { planBuild } from "./turn/plan-build";
import { authorizeImplementation } from "./turn/authorize-implementation";
import { implementBuild } from "./turn/implement-build";
import { completeBuild } from "./turn/complete-build";
import { handleTurnError, settleTurn } from "./turn/settle-turn";

@Injectable()
export class StudioTurnService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly studioBuildRuntime: StudioBuildRuntimeService,
    private readonly runtime: StudioPreviewRuntimeService,
    private readonly snapshots: StudioSnapshotService,
    private readonly gates: StudioGateService,
    private readonly publish: StudioPublishService,
    @InjectPinoLogger(StudioTurnService.name)
    private readonly log: PinoLogger
  ) {}

  async runBuildTurnTask(params: TurnRequest): Promise<void> {
    // An expired dispatch must never reach a model, even after an upstream pause.
    await params.reservation?.started();
    const ctx = await createTurnContext(params, {
      prisma: this.prisma,
      studioBuildRuntime: this.studioBuildRuntime,
      runtime: this.runtime,
      snapshots: this.snapshots,
      gates: this.gates,
      publish: this.publish,
      log: this.log,
      builderAnswerKey: this.builderAnswerKey.bind(this),
    });
    try {
      const sid = ctx.buildSessionId ?? ctx.runtimeSessionId;
      const workspace = await timed(this.log, sid, ctx.turnId, "workspace-open", () => openTurnWorkspace(ctx));
      if (!workspace) return;
      const checkpoint = await timed(this.log, sid, ctx.turnId, "workspace-prepare", () => prepareBuildCheckpoint(workspace));
      if (!checkpoint) return;
      const plan = await planBuild(checkpoint);
      if (!plan) return;
      const approved = await authorizeImplementation(plan);
      if (!approved) return;
      ctx.result.requiresSnapshot = true;
      if (approved.implementationContext) {
        const implementation = await implementBuild(approved);
        if (!implementation) return;
        if (!(await completeBuild(implementation))) return;
      }
      await ctx.recordTurnIncrement(workspace.session);
    } catch (error) {
      await handleTurnError(ctx, error);
    } finally {
      try {
        ctx.stopLifetime();
      } catch (error) {
        this.log.warn({ err: error, turnId: ctx.turnId }, "sandbox lifetime cleanup failed");
      }
      await settleTurn(ctx);
    }
  }

  builderAnswerKey(sessionId: string, requestId: string): string {
    return `atoms:session:${sessionId}:answer:${requestId}`;
  }
}
