import Redis from "ioredis";

import { getRedisConnectionOptions } from "@/infra/redis/redis-connection";

let commandClient: Redis | null = null;
let blockingClient: Redis | null = null;
let subscriberClient: Redis | null = null;

function createRedisClient(): Redis {
  const r = getRedisConnectionOptions();
  return new Redis({
    host: r.host,
    port: r.port,
    username: r.username,
    password: r.password,
    tls: r.tls,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
}

export function getRuntimeRedis(): Redis {
  commandClient ??= createRedisClient();
  return commandClient;
}

export function getRuntimeBlockingRedis(): Redis {
  blockingClient ??= createRedisClient();
  return blockingClient;
}

export function getRuntimeSubscriberRedis(): Redis {
  subscriberClient ??= createRedisClient();
  return subscriberClient;
}
