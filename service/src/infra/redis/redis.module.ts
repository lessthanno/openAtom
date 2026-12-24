import { Global, Inject, Module, OnModuleDestroy } from "@nestjs/common";
import Redis from "ioredis";
import { getRedisConnectionOptions } from "./redis-connection";

export const RedisClient = Symbol.for("REDIS");

@Global()
@Module({
  providers: [{ provide: RedisClient, useFactory: () => new Redis({ ...getRedisConnectionOptions(), maxRetriesPerRequest: null }) }],
  exports: [RedisClient],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(RedisClient) private readonly redis: Redis) {}

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
