import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import type Redis from "ioredis";
import { Public } from "@/common/decorators/public.decorator";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { RedisClient } from "@/infra/redis/redis.module";

@Controller("health")
@SkipThrottle()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(RedisClient) private readonly redis: Redis
  ) {}

  @Get()
  @Public()
  async check() {
    const [db, redis] = await Promise.allSettled([this.prisma.$queryRaw`SELECT 1`, this.redis.ping()]);
    const status = { db: db.status === "fulfilled", redis: redis.status === "fulfilled" };
    if (!status.db || !status.redis) throw new ServiceUnavailableException({ code: "UNHEALTHY", message: "Dependency unavailable", details: status });
    return { ok: true, ...status };
  }
}
