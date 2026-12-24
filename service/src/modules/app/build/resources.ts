import type { PrismaService } from "@/infra/prisma/prisma.service";
import type { BuildQuotaService } from "@/modules/quota/build-quota.service";
import type { ConfigService } from "@nestjs/config";
import type { PinoLogger } from "nestjs-pino";
import type { StudioBuildRuntimeService } from "../studio-build-runtime.service";
import type { StudioPreviewRuntimeService } from "../studio-preview-runtime.service";
import type { StudioPublishService } from "../studio-publish.service";
import type { StudioRefService } from "../studio-ref.service";
import type { StudioTurnService } from "../studio-turn.service";

export interface AppBuildResources {
  prisma: PrismaService;
  configService: ConfigService;
  quota: BuildQuotaService;
  studioBuildRuntime: StudioBuildRuntimeService;
  refs: StudioRefService;
  runtime: StudioPreviewRuntimeService;
  publish: StudioPublishService;
  turns: StudioTurnService;
  log: PinoLogger;
}
