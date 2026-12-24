/**
 * createLogger — the only public entry. Returns a pino instance that:
 *
 *   1. Carries a stable `name` binding so log records are routable per
 *      app/module (service / harness / tools-registry / aiapp:*).
 *   2. Redacts a sensible default set of secret/PII paths (see
 *      `DEFAULT_REDACT` in `./config`). Caller-supplied paths merge on
 *      top, never replace.
 *   3. Ships records over OTLP when the env says so. We intentionally
 *      do NOT pin a specific transport package (e.g.
 *      `pino-opentelemetry-transport`) here — see the docblock on
 *      `shouldEnableOtel` for the rationale. When OTel is on we install
 *      a `multistream` that fans stdout + the OTLP transport so local
 *      dev never loses pretty stdout output.
 *
 * NOTE: this is a SERVER-only module. Don't bundle into the browser —
 * pino's transport plumbing assumes Node worker_threads.
 */

import pino, { type DestinationStream, type Logger, type LoggerOptions } from "pino";

import { DEFAULT_REDACT, type LogLevel, type LoggerConfig } from "./config";
import { OpenObserveSink, createPinoOpenObserveStream, type OpenObserveConfig } from "./openobserve";

export type { Logger } from "pino";

/**
 * Heuristic for whether to enable OTLP log shipping when the caller did
 * not pass an explicit `otel` flag.
 *
 * Decision: "OTel on" means BOTH
 *   - an endpoint is configured (otherwise nothing to ship to), AND
 *   - the operator has not explicitly opted out via `OTEL_DISABLED=1` or
 *     `OTEL_DISABLE_LOG_SENDING=1`.
 *
 * Why an env hook here and a separate one in `service/instrumentation.ts`:
 * traces and logs share the OTel SDK but ship through different
 * transports. Operators sometimes want traces on but logs off (cost,
 * cardinality), so we honour `OTEL_DISABLE_LOG_SENDING` independently.
 */
function shouldEnableOtel(): boolean {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint || !endpoint.trim()) return false;
  if (process.env.OTEL_DISABLED === "1") return false;
  if (process.env.OTEL_DISABLE_LOG_SENDING === "1") return false;
  return true;
}

/**
 * Resolve the OTLP pino transport at runtime, not import-time.
 *
 * Exported for test injection. Production callers should never touch
 * this — they go through `createLogger`.
 *
 * Why dynamic resolution: `pino-opentelemetry-transport` is an optional
 * peer. The monorepo's web/browser bundles import `@atoms-demo/logger` for
 * types and would explode at install time if the OTLP transport were a
 * hard dep. Returning `null` here makes OTel-on a no-op when the
 * transport isn't installed, instead of crashing the process.
 */
export function resolveOtelTransport(): DestinationStream | null {
  try {
    // require is intentional — keeps the transport out of the bundler
    // graph for ESM-only consumers (web/harness).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const transport = require("pino-opentelemetry-transport") as {
      default?: (opts?: Record<string, unknown>) => DestinationStream;
    };
    const factory = typeof transport === "function" ? (transport as unknown as (opts?: Record<string, unknown>) => DestinationStream) : transport?.default;
    if (typeof factory !== "function") return null;
    return factory({
      loggerName: process.env.OTEL_SERVICE_NAME ?? "atoms",
      severityNumberMap: undefined,
    });
  } catch {
    return null;
  }
}

function resolveLevel(explicit: LogLevel | undefined): LogLevel {
  if (explicit) return explicit;
  const envLevel = process.env.LOG_LEVEL?.toLowerCase();
  const valid: ReadonlyArray<LogLevel> = ["trace", "debug", "info", "warn", "error", "fatal"];
  if (envLevel && (valid as readonly string[]).includes(envLevel)) {
    return envLevel as LogLevel;
  }
  return "info";
}

function mergeRedact(extra: string[] | undefined): string[] {
  if (!extra || extra.length === 0) return [...DEFAULT_REDACT];
  const seen = new Set<string>(DEFAULT_REDACT);
  for (const path of extra) seen.add(path);
  return Array.from(seen);
}

/**
 * Build the pino LoggerOptions bag from a LoggerConfig.
 *
 * Exported for tests so a custom destination stream can be plugged in
 * via `pino(buildPinoOptions(cfg), sink)` while preserving the exact
 * option assembly used in production. Not part of the public API for
 * application callers — they should always go through `createLogger`.
 */
export function buildPinoOptions(config: LoggerConfig): LoggerOptions {
  const level = resolveLevel(config.level);
  const redactPaths = mergeRedact(config.redact);
  return {
    name: config.name,
    level,
    redact: {
      paths: redactPaths,
      censor: "[REDACTED]",
      remove: false,
    },
    base: {
      service: process.env.OTEL_SERVICE_NAME ?? config.name,
      env: process.env.APP_ENV ?? process.env.NODE_ENV ?? "unknown",
      version: process.env.GIT_SHA ?? "unknown",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
}

/**
 * Module-private cache so repeat createLogger() calls in the same
 * process share ONE OpenObserveSink instead of opening N HTTP clients
 * (one per call site). Keyed by URL+job — distinct apps in the same
 * process (rare, but aiapps + service co-located in tests) stay
 * isolated.
 */
const openObserveSinkCache = new Map<string, OpenObserveSink>();

/**
 * Acquire or build the shared OpenObserve sink for this config. Exposed
 * for tests + the polymarket aiapp logger (which talks to the sink
 * directly without going through pino).
 */
export function getOpenObserveSink(config: OpenObserveConfig): OpenObserveSink {
  const key = `${config.url}::${config.job}`;
  let sink = openObserveSinkCache.get(key);
  if (!sink) {
    sink = new OpenObserveSink(config);
    openObserveSinkCache.set(key, sink);
  }
  return sink;
}

/**
 * Test-only: tear down every cached sink. Pair with `vi.useRealTimers()`
 * in afterAll to keep the worker from being kept open by interval
 * timers.
 */
export async function __resetOpenObserveSinks(): Promise<void> {
  for (const sink of openObserveSinkCache.values()) {
    await sink.close();
  }
  openObserveSinkCache.clear();
}

/**
 * Create a configured pino logger. Safe to call multiple times — each
 * call returns an independent instance, so per-module child bindings
 * stay isolated (no accidental name shadowing across packages).
 */
export function createLogger(config: LoggerConfig): Logger {
  const options = buildPinoOptions(config);
  const otelEnabled = config.otel ?? shouldEnableOtel();
  const ooConfig: OpenObserveConfig | null = config.openobserve && typeof config.openobserve === "object" ? config.openobserve : null;

  // Hot path: no extra transports → plain pino.
  if (!otelEnabled && !ooConfig) {
    return pino(options);
  }

  const streams: Array<{ stream: DestinationStream }> = [{ stream: pino.destination({ sync: false }) }];

  if (otelEnabled) {
    const otelStream = resolveOtelTransport();
    if (otelStream) streams.push({ stream: otelStream });
    // If the transport package is missing we silently degrade — see
    // shouldEnableOtel() docblock for the rationale.
  }

  if (ooConfig) {
    const sink = getOpenObserveSink(ooConfig);
    // multistream wants a node Writable-ish; our adapter exposes
    // `write` which is enough for pino's serialiser.
    streams.push({
      stream: createPinoOpenObserveStream(sink) as unknown as DestinationStream,
    });
  }

  return pino(options, pino.multistream(streams));
}

/**
 * Convenience wrapper around `parent.child(bindings)` so callers don't
 * have to import `Logger` just to type the parent.
 */
export function getChildLogger(parent: Logger, bindings: Record<string, unknown>): Logger {
  return parent.child(bindings);
}
