import type { PrismaService } from "@/infra/prisma/prisma.service";
import type { ConfigService } from "@nestjs/config";
import type { PinoLogger } from "nestjs-pino";
import type { StudioPreviewRuntimeService } from "../studio-preview-runtime.service";
import type { StudioRefService } from "../studio-ref.service";
import type { StudioSnapshotService } from "../studio-snapshot.service";

export interface StudioPublishResources {
  prisma: PrismaService;
  configService: ConfigService;
  refs: StudioRefService;
  runtime: StudioPreviewRuntimeService;
  snapshots: StudioSnapshotService;
  log: PinoLogger;
  activeDeploys: Map<string, AbortController>;
}
