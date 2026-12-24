import { VersionPreviewController } from "./version-preview.controller";
import { VersionPreviewService } from "./version-preview.service";
import { QuotaModule } from "@/modules/quota/quota.module";
import { Module } from "@nestjs/common";
import { VersionAccessController } from "./version-access.controller";
import { VersionAccessService } from "./version-access.service";
import { AppBuildController } from "./app.controller";
import { AppBuildService } from "./app.service";
import { StudioBuildExecutionRepository } from "./studio-build-execution.repository";
import { StudioBuildRuntimeService } from "./studio-build-runtime.service";
import { StudioGateService } from "./studio-gate.service";
import { StudioPreviewRuntimeService } from "./studio-preview-runtime.service";
import { StudioPreviewService } from "./studio-preview.service";
import { StudioPublishService } from "./studio-publish.service";
import { StudioReportService } from "./studio-report.service";
import { StudioRefService } from "./studio-ref.service";
import { StudioSnapshotService } from "./studio-snapshot.service";
import { StudioTurnService } from "./studio-turn.service";

@Module({
  imports: [QuotaModule],
  controllers: [AppBuildController, VersionPreviewController, VersionAccessController],
  providers: [
    VersionPreviewService,
    AppBuildService,
    VersionAccessService,
    StudioRefService,
    StudioReportService,
    StudioPreviewRuntimeService,
    StudioSnapshotService,
    StudioGateService,
    StudioPreviewService,
    StudioPublishService,
    StudioTurnService,
    StudioBuildExecutionRepository,
    StudioBuildRuntimeService,
  ],
})
export class AppBuildModule {}
