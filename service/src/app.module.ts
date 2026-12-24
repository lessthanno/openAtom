import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_GUARD, APP_PIPE } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { LoggerModule } from "nestjs-pino";
import { ZodValidationPipe } from "nestjs-zod";
import { randomUUID } from "node:crypto";

import { HttpExceptionFilter } from "./common/filters/http-exception.filter";
import { ZodExceptionFilter } from "./common/filters/zod-exception.filter";
import { AuthGuard } from "./common/guards/auth.guard";
import { PrismaModule } from "./infra/prisma/prisma.module";
import { RedisModule } from "./infra/redis/redis.module";
import { AppBuildModule } from "./modules/app/app.module";
import { HealthController } from "./modules/health/health.controller";
import { SessionModule } from "./modules/session/session.module";
import { VisitorModule } from "./modules/visitor/visitor.module";

const isProduction = process.env.NODE_ENV === "production";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? "info",
        genReqId: () => randomUUID(),
        ...(isProduction ? {} : { transport: { target: "pino-pretty", options: { singleLine: true, ignore: "pid,hostname" } } }),
        customLogLevel: (req, res, err) => {
          if (err || res.statusCode >= 500) return "error";
          if (res.statusCode >= 400) return "warn";
          return req.url?.startsWith("/api/health") ? "silent" : "info";
        },
        serializers: {
          req: (req: { id?: string; method?: string; url?: string }) => ({
            id: req.id,
            method: req.method,
            url: req.url?.split("?")[0].replace(/(\/share\/)[^/]+/i, "$1[redacted]"),
          }),
        },
        redact: ["req.headers.authorization", "req.headers.cookie", "res.headers.set-cookie"],
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 600 }]),
    PrismaModule,
    RedisModule,
    VisitorModule,
    SessionModule,
    AppBuildModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
    { provide: APP_FILTER, useClass: ZodExceptionFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
