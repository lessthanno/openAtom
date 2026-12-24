import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient, buildMariaDbAdapter } from "../../db";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Prisma");

  constructor() {
    super({
      adapter: buildMariaDbAdapter(process.env.DATABASE_URL),
      log: [
        { level: "warn", emit: "event" },
        { level: "error", emit: "event" },
      ],
    });
    const events = this as unknown as { $on(event: "warn" | "error", listener: (e: { message: string }) => void): void };
    events.$on("warn", (e) => this.log.warn(e.message));
    events.$on("error", (e) => this.log.error(e.message));
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
