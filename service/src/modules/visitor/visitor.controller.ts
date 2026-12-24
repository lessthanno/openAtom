import { Controller, Get, HttpCode, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { CurrentUser } from "@/common/decorators/current-user.decorator";
import { Public } from "@/common/decorators/public.decorator";
import type { AuthUser } from "@/common/guards/auth.guard";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { BuildQuotaService } from "@/modules/quota/build-quota.service";
import { signVisitorToken } from "./visitor-token";

@ApiTags("visitor")
@Controller("visitor")
export class VisitorController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quota: BuildQuotaService
  ) {}

  /** Issue an anonymous identity. The browser keeps the token; no sign-up. */
  @Post()
  @Public()
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  async create() {
    const user = await this.prisma.user.create({ data: {}, select: { id: true } });
    return { token: signVisitorToken(user.id), visitor: user, quota: await this.quota.usage(user.id) };
  }

  @Get("me")
  @ApiBearerAuth()
  async me(@CurrentUser() user: AuthUser) {
    return { visitor: user, quota: await this.quota.usage(user.id) };
  }
}
