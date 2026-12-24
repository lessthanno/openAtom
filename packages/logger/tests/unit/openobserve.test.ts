/**
 * Coverage for the OpenObserve HTTP transport.
 *
 * Strategy: inject a fake `fetch` so we can assert on the URL, headers,
 * and body shape WITHOUT touching the network. Each test owns its sink
 * and tears it down via `close()` to avoid a leaked interval timer
 * holding the worker open at the end of the run.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OpenObserveSink,
  createPinoOpenObserveStream,
  getOpenObserveConfigFromEnv,
  pinoLevelToOpenObserve,
  pinoRecordToOpenObserve,
  type OpenObserveConfig,
} from "@/openobserve";

type FetchArgs = { url: string; init: RequestInit };

function makeFakeFetch(opts: { status?: number; failOnce?: boolean; failAlways?: boolean }): {
  fetch: typeof fetch;
  calls: FetchArgs[];
} {
  const calls: FetchArgs[] = [];
  let nthCall = 0;
  const impl = (async (input: string | URL, init?: RequestInit): Promise<Response> => {
    nthCall++;
    calls.push({ url: String(input), init: init ?? {} });
    if (opts.failAlways) throw new Error("network down");
    if (opts.failOnce && nthCall === 1) throw new Error("transient");
    const status = opts.status ?? 200;
    return new Response("", { status });
  }) as unknown as typeof fetch;
  return { fetch: impl, calls };
}

function baseConfig(over: Partial<OpenObserveConfig> = {}): OpenObserveConfig {
  return {
    url: "http://oo.test/api/tok/default/_json",
    auth: "dXNlcjpwYXNz", // base64("user:pass")
    job: "test-job",
    batchSize: 50,
    flushIntervalMs: 0, // tests trigger flush explicitly
    ...over,
  };
}

describe("OpenObserveSink", () => {
  let sinks: OpenObserveSink[] = [];

  beforeEach(() => {
    sinks = [];
  });

  afterEach(async () => {
    for (const s of sinks) await s.close();
    vi.restoreAllMocks();
  });

  function track(s: OpenObserveSink): OpenObserveSink {
    sinks.push(s);
    return s;
  }

  it("send() enqueues entries; flush() posts JSON array with Basic auth and Content-Type", async () => {
    const { fetch, calls } = makeFakeFetch({ status: 200 });
    const sink = track(new OpenObserveSink(baseConfig({ fetch, batchSize: 50 })));
    sink.send({ level: "info", log: "hello", step: "s1" });
    sink.send({ level: "warn", log: "world" });
    await sink.flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://oo.test/api/tok/default/_json");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Basic dXNlcjpwYXNz");
    expect(headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(calls[0]!.init.body as string) as Array<{
      level: string;
      job: string;
      log: string;
      step?: string;
    }>;
    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({ level: "info", job: "test-job", log: "hello", step: "s1" });
    expect(body[1]).toMatchObject({ level: "warn", job: "test-job", log: "world" });
  });

  it("flushes immediately when batchSize is reached", async () => {
    const { fetch, calls } = makeFakeFetch({ status: 200 });
    const sink = track(new OpenObserveSink(baseConfig({ fetch, batchSize: 3 })));
    sink.send({ level: "info", log: "a" });
    sink.send({ level: "info", log: "b" });
    expect(calls).toHaveLength(0);
    sink.send({ level: "info", log: "c" });
    // batch-triggered flush is async-detached; let it settle.
    await sink.flush();
    expect(calls.length).toBeGreaterThanOrEqual(1);
    const total = calls.reduce((n, c) => n + (JSON.parse(c.init.body as string) as unknown[]).length, 0);
    expect(total).toBe(3);
  });

  it("flushIntervalMs triggers a flush via setInterval", async () => {
    vi.useFakeTimers();
    const { fetch, calls } = makeFakeFetch({ status: 200 });
    const sink = track(new OpenObserveSink(baseConfig({ fetch, flushIntervalMs: 1000 })));
    sink.send({ level: "info", log: "tick" });
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    // Drain any pending microtasks the timer queued.
    await sink.flush();
    expect(calls.length).toBeGreaterThanOrEqual(1);
  });

  it("close() flushes pending entries and clears the timer", async () => {
    const { fetch, calls } = makeFakeFetch({ status: 200 });
    const sink = new OpenObserveSink(baseConfig({ fetch, flushIntervalMs: 99999 }));
    sink.send({ level: "info", log: "bye" });
    await sink.close();
    expect(calls).toHaveLength(1);
    const body = JSON.parse(calls[0]!.init.body as string) as unknown[];
    expect(body).toHaveLength(1);
    // After close, further sends are dropped (closed flag).
    sink.send({ level: "info", log: "post-close" });
    await sink.flush();
    expect(calls).toHaveLength(1);
  });

  it("HTTP 500 falls back to console.error after one retry; never throws", async () => {
    const { fetch, calls } = makeFakeFetch({ status: 500 });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const sink = track(new OpenObserveSink(baseConfig({ fetch })));
    sink.send({ level: "error", log: "boom" });
    await expect(sink.flush()).resolves.toBeUndefined();
    // initial POST + 1 retry = 2 calls.
    expect(calls).toHaveLength(2);
    expect(errSpy).toHaveBeenCalled();
    const msg = String(errSpy.mock.calls[0]?.[0] ?? "");
    expect(msg).toMatch(/openobserve/);
  });

  it("network throw also falls back via retry path", async () => {
    const { fetch, calls } = makeFakeFetch({ failAlways: true });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const sink = track(new OpenObserveSink(baseConfig({ fetch })));
    sink.send({ level: "info", log: "nope" });
    await expect(sink.flush()).resolves.toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(errSpy).toHaveBeenCalled();
  });

  it("recovers when first attempt fails and retry succeeds", async () => {
    const { fetch, calls } = makeFakeFetch({ failOnce: true, status: 200 });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const sink = track(new OpenObserveSink(baseConfig({ fetch })));
    sink.send({ level: "info", log: "second-try" });
    await sink.flush();
    expect(calls).toHaveLength(2);
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("schema: level/job/log are always present on every emitted entry", async () => {
    const { fetch, calls } = makeFakeFetch({ status: 200 });
    const sink = track(new OpenObserveSink(baseConfig({ fetch })));
    sink.send({ level: "debug", log: "" }); // even empty log allowed
    sink.send({ level: "error", log: "x" });
    await sink.flush();
    const body = JSON.parse(calls[0]!.init.body as string) as Array<Record<string, unknown>>;
    for (const row of body) {
      expect(typeof row.level).toBe("string");
      expect(row.job).toBe("test-job");
      expect(typeof row.log).toBe("string");
    }
  });
});

describe("pino → OpenObserve transform", () => {
  it("maps numeric pino levels to the four OpenObserve buckets", () => {
    expect(pinoLevelToOpenObserve(10)).toBe("debug");
    expect(pinoLevelToOpenObserve(20)).toBe("debug");
    expect(pinoLevelToOpenObserve(30)).toBe("info");
    expect(pinoLevelToOpenObserve(40)).toBe("warn");
    expect(pinoLevelToOpenObserve(50)).toBe("error");
    expect(pinoLevelToOpenObserve(60)).toBe("error"); // fatal collapses
  });

  it("converts a numeric time to ISO 8601 and msg → log", () => {
    const t = Date.UTC(2026, 4, 26, 12, 0, 0);
    const out = pinoRecordToOpenObserve({
      level: 30,
      time: t,
      msg: "session opened",
    });
    expect(out.log).toBe("session opened");
    expect(out.ts).toBe(new Date(t).toISOString());
    expect(out.level).toBe("info");
  });

  it("passes through ISO string time untouched", () => {
    const out = pinoRecordToOpenObserve({
      level: 40,
      time: "2026-05-26T12:00:00.000Z",
      msg: "x",
    });
    expect(out.ts).toBe("2026-05-26T12:00:00.000Z");
  });

  it("hoists app_id / step / duration_ms into typed columns", () => {
    const out = pinoRecordToOpenObserve({
      level: 30,
      time: 1,
      msg: "ok",
      app_id: "u-1",
      step: "auth.verify",
      duration_ms: 42,
      extra: { a: 1 },
    });
    expect(out.app_id).toBe("u-1");
    expect(out.step).toBe("auth.verify");
    expect(out.duration_ms).toBe(42);
    expect(out.metadata).toBeTypeOf("string");
    expect(JSON.parse(out.metadata!)).toEqual({ extra: { a: 1 } });
  });

  it("hoists err.stack into the `error` column", () => {
    const out = pinoRecordToOpenObserve({
      level: 50,
      time: 1,
      msg: "boom",
      err: { stack: "Error: boom\n  at x", message: "boom" },
    });
    expect(out.error).toContain("Error: boom");
  });

  it("strips pid/hostname/v noise from metadata", () => {
    const out = pinoRecordToOpenObserve({
      level: 30,
      time: 1,
      msg: "x",
      pid: 1,
      hostname: "h",
      v: 1,
      keep: "yes",
    });
    expect(JSON.parse(out.metadata!)).toEqual({ keep: "yes" });
  });
});

describe("createPinoOpenObserveStream", () => {
  it("parses NDJSON pino lines and feeds the sink", async () => {
    const { fetch, calls } = makeFakeFetch({ status: 200 });
    const sink = new OpenObserveSink(baseConfig({ fetch, flushIntervalMs: 0 }));
    const stream = createPinoOpenObserveStream(sink);
    stream.write(`${JSON.stringify({ level: 30, time: 1, msg: "a" })}\n` + `${JSON.stringify({ level: 50, time: 2, msg: "b", err: { message: "x" } })}\n`);
    // Non-JSON line is tolerated.
    stream.write("garbage line\n");
    // Pino record without numeric level is skipped.
    stream.write(`${JSON.stringify({ msg: "no-level" })}\n`);
    await sink.flush();
    await sink.close();
    const body = JSON.parse(calls[0]!.init.body as string) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(2);
    expect(body[0]!.log).toBe("a");
    expect(body[1]!.error).toBe("x");
  });
});
