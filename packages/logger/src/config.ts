/**
 * LoggerConfig — shape of inputs to `createLogger`.
 *
 * Intentionally minimal: `name` is the only required field. Everything
 * else has a working default so the call site can stay `createLogger({
 * name: "service" })`.
 */
export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";

import type { OpenObserveConfig } from "./openobserve";

export interface LoggerConfig {
  /** App / module name; emitted as the `name` binding on every record. */
  name: string;
  /** Pino level. Defaults to `process.env.LOG_LEVEL ?? "info"`. */
  level?: LogLevel;
  /**
   * Whether to ship records over OTLP in addition to stdout.
   *
   * Defaults to `true` IFF `OTEL_EXPORTER_OTLP_ENDPOINT` is set AND
   * `OTEL_DISABLED` / `OTEL_DISABLE_LOG_SENDING` are not truthy. We
   * intentionally do not require the caller to know whether OTel is
   * wired — config does the right thing.
   */
  otel?: boolean;
  /**
   * OpenObserve HTTP sink (central log collector). When set, log
   * records fan out to stdout AND OpenObserve via pino multistream.
   * Disabled by default; service-side code wires it from env. Set
   * explicitly to `false` to force-off even when env says on.
   */
  openobserve?: OpenObserveConfig | false;
  /**
   * Redact paths (pino syntax) — fields scrubbed before the record is
   * serialised. Caller-provided paths are merged with `DEFAULT_REDACT`,
   * never replaced, to prevent a careless override from leaking PII.
   */
  redact?: string[];
}

/**
 * Sensitive fields scrubbed by default. Covers HTTP auth headers, the
 * common secret keys we pass through structured logs, and Anthropic /
 * OAuth tokens. Adding to this list is cheap; removing requires
 * justification on the PR.
 */
export const DEFAULT_REDACT: readonly string[] = [
  "password",
  "token",
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "apiKey",
  "secret",
  "ANTHROPIC_API_KEY",
  "*.password",
  "*.token",
  "*.authorization",
  "*.apiKey",
  "*.secret",
  'headers["authorization"]',
  'headers["cookie"]',
  'headers["x-api-key"]',
];
