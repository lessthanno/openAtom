import type { PrismaService } from "@/infra/prisma/prisma.service";
import type { PinoLogger } from "nestjs-pino";
import type { StudioPreviewRuntimeService } from "../studio-preview-runtime.service";
import type { StudioRefService } from "../studio-ref.service";

export interface StudioSnapshotResources {
  prisma: PrismaService;
  refs: StudioRefService;
  runtime: StudioPreviewRuntimeService;
  log: PinoLogger;
}
