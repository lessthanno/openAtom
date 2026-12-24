import "reflect-metadata";
// Keep first: modules read process.env while they are being imported.
import { writeBootstrapStderr } from "./lib/load-env";
import fastifyCors from "@fastify/cors";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Logger } from "nestjs-pino";
import { patchNestJsSwagger } from "nestjs-zod";
import { AppModule } from "./app.module";
import { initWarmPool, prewarmPool } from "./lib/sandbox-warm-pool";
import { assertVisitorTokenConfigured } from "./modules/visitor/visitor-token";

const DEFAULT_PORT = 3601;

async function bootstrap() {
  assertVisitorTokenConfigured();

  // Only the local reverse proxy may set X-Forwarded-For; rate limits depend on it.
  const adapter = new FastifyAdapter({ logger: false, trustProxy: "loopback, uniquelocal", bodyLimit: 10 * 1024 * 1024 });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, { bufferLogs: true, logger: false, abortOnError: false });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  app.setGlobalPrefix("api");

  const origins = (process.env.API_CORS_ORIGINS ?? "http://localhost:3600")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  await app.register(fastifyCors as never, { origin: origins, allowedHeaders: ["Content-Type", "Authorization"] } as never);

  if (process.env.NODE_ENV !== "production") {
    patchNestJsSwagger();
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle("openAtom API").addBearerAuth().build());
    SwaggerModule.setup("api/docs", app, document);
  }

  const port = Number(process.env.API_PORT) || DEFAULT_PORT;
  await app.listen(port, "0.0.0.0");
  const log = app.get(Logger);
  log.log(`API ready on http://localhost:${port}`);

  // Warm sandboxes keep billing while idle, so the pool is opt-in.
  const poolSize = Number(process.env.SANDBOX_WARM_POOL_SIZE) || 0;
  if (process.env.E2B_API_KEY && process.env.E2B_TEMPLATE_ID && poolSize > 0) {
    initWarmPool({ templateId: process.env.E2B_TEMPLATE_ID, apiKey: process.env.E2B_API_KEY, targetSize: poolSize });
    prewarmPool(60_000)
      .then((filled) => log.log(`Prewarmed ${filled}/${poolSize} sandboxes`))
      .catch((error: Error) => log.warn(`Prewarm failed: ${error.message}`));
  }
}

// A rejected background call must not end builds that are still running.
process.on("unhandledRejection", (reason) => writeBootstrapStderr("error", "unhandledRejection", reason));

bootstrap().catch((error) => {
  writeBootstrapStderr("fatal", "bootstrap failed", error);
  process.exit(1);
});
