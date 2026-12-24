import { PrismaMariaDb } from "@prisma/adapter-mariadb";

export interface AdapterOverrides {
  connectionLimit?: number;
  ssl?: { rejectUnauthorized: boolean };
  /**
   * Per-connection handshake timeout (ms). The mariadb-node default of
   * 1000ms is too tight for transcontinental dev DBs over VPN, which
   * routinely take 1.5-3s to complete TLS + auth. When we miss it,
   * every pool slot starves and Prisma surfaces a 10s "pool timeout"
   * with active=0 idle=0 — confusing because the real failure is
   * upstream. Default 10s here; override per-env if needed.
   */
  connectTimeoutMs?: number;
}

function readConnectTimeout(searchParams: URLSearchParams, overrides: AdapterOverrides): number {
  if (typeof overrides.connectTimeoutMs === "number") {
    return overrides.connectTimeoutMs;
  }
  const fromUrl = searchParams.get("connect_timeout");
  if (fromUrl) return Number(fromUrl) * 1000;
  const fromEnv = process.env.DATABASE_CONNECT_TIMEOUT_MS;
  if (fromEnv) return Number(fromEnv);
  return 10_000;
}

function readConnectionLimit(searchParams: URLSearchParams, overrides: AdapterOverrides): number {
  if (typeof overrides.connectionLimit === "number") {
    return overrides.connectionLimit;
  }
  const fromUrl = searchParams.get("connection_limit");
  if (fromUrl) return Number(fromUrl);
  const fromEnv = process.env.DATABASE_POOL_LIMIT;
  if (fromEnv) return Number(fromEnv);
  return 30;
}

function readSsl(searchParams: URLSearchParams, overrides: AdapterOverrides): { rejectUnauthorized: boolean } | undefined {
  if (overrides.ssl) return overrides.ssl;
  const sslAccept = searchParams.get("sslaccept");
  if (sslAccept === "accept_invalid_certs") {
    return { rejectUnauthorized: false };
  }
  if (sslAccept === "strict") {
    return { rejectUnauthorized: true };
  }
  return undefined;
}

export function buildMariaDbAdapter(databaseUrl = process.env.DATABASE_URL, overrides: AdapterOverrides = {}): PrismaMariaDb {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set");
  }

  const parsed = new URL(databaseUrl);
  const ssl = readSsl(parsed.searchParams, overrides);

  // Prisma v7 no longer reads URL pool options from datasource.url directly.
  // Keep compatibility with existing env by translating connection_limit/sslaccept.
  return new PrismaMariaDb({
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ""),
    connectionLimit: readConnectionLimit(parsed.searchParams, overrides),
    connectTimeout: readConnectTimeout(parsed.searchParams, overrides),
    idleTimeout: 60,
    acquireTimeout: 30_000,
    ...(ssl ? { ssl } : {}),
  });
}
