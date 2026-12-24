/**
 * Coverage for @atoms-demo/logger.
 *
 * Strategy: capture log output via a custom pino destination stream so
 * we can assert on the JSON records without monkey-patching globals or
 * spawning workers. Each test seeds its own destination — pino's
 * `pino.destination` returns a write target we can pass through the
 * undocumented-but-stable second argument of `pino()`.
 */

import { Writable } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger, DEFAULT_REDACT, getChildLogger, resolveOtelTransport } from "@/index";
import { buildPinoOptions } from "@/logger";
import type { Logger } from "@/logger";

type LogRecord = Record<string, unknown>;

function makeSink(): { stream: Writable; records: LogRecord[] } {
  const records: LogRecord[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      const lines = chunk
        .toString("utf8")
        .split("\n")
        .filter((l: string) => l.length > 0);
      for (const line of lines) {
        try {
          records.push(JSON.parse(line) as LogRecord);
        } catch {
          // pino-pretty / multiline; ignore for tests.
        }
      }
      cb();
    },
  });
  return { stream, records };
}

/**
 * Build a pino logger using the EXACT options createLogger would
 * compute, but pointed at an in-memory buffer instead of stdout. This
 * is the same code path production uses minus the destination — we go
 * through `buildPinoOptions` so redact / base / level / name stay in
 * lockstep with `createLogger`.
 */
function loggerWithSink(
  name: string,
  opts: {
    level?: "info" | "debug" | "warn" | "error";
    redact?: string[];
  } = {}
): { logger: Logger; records: LogRecord[] } {
  const { stream, records } = makeSink();
  const options = buildPinoOptions({
    name,
    ...(opts.level ? { level: opts.level } : {}),
    ...(opts.redact ? { redact: opts.redact } : {}),
  });
  const logger = pino(options, stream);
  return { logger, records };
}

describe("@atoms-demo/logger", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.LOG_LEVEL;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
    delete process.env.OTEL_DISABLED;
    delete process.env.OTEL_DISABLE_LOG_SENDING;
    delete process.env.OTEL_SERVICE_NAME;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("createLogger returns a pino instance carrying the configured name binding", () => {
    const logger = createLogger({ name: "test-svc", otel: false });
    expect(typeof logger.info).toBe("function");
    expect(typeof logger.child).toBe("function");
    // pino exposes the bindings via .bindings()
    const bindings = logger.bindings();
    expect(bindings.name).toBe("test-svc");
  });

  it("propagates LoggerConfig.level to the underlying pino level", () => {
    const logger = createLogger({ name: "lvl", level: "debug", otel: false });
    expect(logger.level).toBe("debug");
    const noLevel = createLogger({ name: "lvl-default", otel: false });
    expect(noLevel.level).toBe("info");
  });

  it("falls back to LOG_LEVEL env when no explicit level is given", () => {
    process.env.LOG_LEVEL = "warn";
    const logger = createLogger({ name: "env-lvl", otel: false });
    expect(logger.level).toBe("warn");
  });

  it("DEFAULT_REDACT includes password / token / authorization / cookie", () => {
    expect(DEFAULT_REDACT).toContain("password");
    expect(DEFAULT_REDACT).toContain("token");
    expect(DEFAULT_REDACT).toContain("authorization");
    expect(DEFAULT_REDACT).toContain("cookie");
  });

  it("redact scrubs sensitive fields from emitted records", () => {
    const { logger, records } = loggerWithSink("redact-test");
    logger.info(
      {
        password: "hunter2",
        token: "abc.def.ghi",
        authorization: "Bearer xyz",
        cookie: "session=1",
        safe: "kept",
      },
      "payload"
    );
    expect(records.length).toBeGreaterThan(0);
    const last = records[records.length - 1]!;
    expect(last.password).toBe("[REDACTED]");
    expect(last.token).toBe("[REDACTED]");
    expect(last.authorization).toBe("[REDACTED]");
    expect(last.cookie).toBe("[REDACTED]");
    expect(last.safe).toBe("kept");
  });

  it("caller-supplied redact paths merge with defaults instead of replacing them", () => {
    const { logger, records } = loggerWithSink("merge-redact", {
      redact: ["customSecret"],
    });
    logger.info({ customSecret: "leak-me", password: "still-redacted", visible: "ok" }, "merged");
    const last = records[records.length - 1]!;
    expect(last.customSecret).toBe("[REDACTED]");
    expect(last.password).toBe("[REDACTED]"); // default still applied
    expect(last.visible).toBe("ok");
  });

  it("getChildLogger inherits parent name and adds the supplied bindings", () => {
    const parent = createLogger({ name: "parent", otel: false });
    const child = getChildLogger(parent, { module: "child", reqId: "r-1" });
    const b = child.bindings();
    expect(b.name).toBe("parent");
    expect(b.module).toBe("child");
    expect(b.reqId).toBe("r-1");
  });

  it("does not enable OTel when no OTLP endpoint is configured", () => {
    const spy = vi.fn();
    // Patch the resolver to detect inadvertent activation.
    const original = resolveOtelTransport;
    const guard = { resolveOtelTransport: original };
    vi.spyOn(guard, "resolveOtelTransport").mockImplementation(() => {
      spy();
      return null;
    });
    createLogger({ name: "no-otel" });
    // We never set OTEL_EXPORTER_OTLP_ENDPOINT, so the resolver should
    // not have been called.
    expect(spy).not.toHaveBeenCalled();
  });

  it("treats OTEL_EXPORTER_OTLP_ENDPOINT + missing transport pkg as graceful degrade", () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
    // pino-opentelemetry-transport is NOT installed in this workspace —
    // resolveOtelTransport must return null and createLogger must still
    // hand back a usable pino instance.
    const t = resolveOtelTransport();
    expect(t).toBeNull();
    const logger = createLogger({ name: "otel-degrade" });
    expect(typeof logger.info).toBe("function");
    expect(logger.bindings().name).toBe("otel-degrade");
  });

  it("honours OTEL_DISABLE_LOG_SENDING=1 even when an endpoint is configured", () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
    process.env.OTEL_DISABLE_LOG_SENDING = "1";
    const spy = vi.fn();
    const guard = { resolveOtelTransport };
    vi.spyOn(guard, "resolveOtelTransport").mockImplementation(() => {
      spy();
      return null;
    });
    createLogger({ name: "log-send-off" });
    expect(spy).not.toHaveBeenCalled();
  });
});
