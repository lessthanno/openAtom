import { CurrentUser } from "@/common/decorators/current-user.decorator";
import type { AuthUser } from "@/common/guards/auth.guard";
import { Controller, Get, Header, HttpCode, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { VersionAccessService } from "./version-access.service";

@ApiTags("app")
@ApiBearerAuth()
@Controller()
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class VersionAccessController {
  constructor(private readonly access: VersionAccessService) {}

  @Get("app/:id/versions/:versionId/code")
  @Header("Cache-Control", "private, no-store")
  code(@Param("id") id: string, @Param("versionId") versionId: string, @CurrentUser() user: AuthUser) {
    return this.access.code(id, versionId, user);
  }

  @Post("app/:id/versions/:versionId/share")
  @Header("Cache-Control", "no-store")
  @HttpCode(200)
  share(@Param("id") id: string, @Param("versionId") versionId: string, @CurrentUser() user: AuthUser) {
    return this.access.share(id, versionId, user);
  }

  @Get("share/:token")
  @Header("Cache-Control", "no-store")
  metadata(@Param("token") token: string) {
    return this.access.metadata(token);
  }
}
