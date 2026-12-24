import { Controller, Header, HttpCode, Param, Post, Res } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { CurrentUser } from "@/common/decorators/current-user.decorator";
import type { AuthUser } from "@/common/guards/auth.guard";
import { VersionPreviewService } from "./version-preview.service";

function untilDisconnect(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.once("close", () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return AbortSignal.any([controller.signal, AbortSignal.timeout(110_000)]);
}

@ApiTags("app")
@ApiBearerAuth()
@Controller()
@Throttle({ default: { limit: 6, ttl: 60_000 } })
export class VersionPreviewController {
  constructor(private readonly previews: VersionPreviewService) {}

  @Post("app/:id/versions/:versionId/preview")
  @Header("Cache-Control", "private, no-store")
  @HttpCode(200)
  owned(@Param("id") id: string, @Param("versionId") versionId: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.previews.owned(id, versionId, user, untilDisconnect(reply));
  }

  @Post("share/:token/preview")
  @Header("Cache-Control", "private, no-store")
  @HttpCode(200)
  shared(@Param("token") token: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.previews.shared(token, user, untilDisconnect(reply));
  }
}
