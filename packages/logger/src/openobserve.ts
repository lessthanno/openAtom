/**
 * OpenObserve HTTP sink — central log collector for the atoms fleet.
 *
 * Why an in-process HTTP sink instead of an OTLP collector:
 *   - aiapps/* deploy as standalone Fly machines (one Next.js + Fastify
 *     process per app) with no sidecar collector. Pushing to a hosted
 *     OpenObserve over HTTPS is one less piece of infra to operate.
 *   - The shape OpenObserve wants is a flat `{level, job, log, ...}` JSON
 *     array, not OTLP protobuf. Doing the conversion here keeps pino's
 *     transport graph small (multistream + this sink).
 *
 * Buffering contract:
 *   - `send()` is fire-and-forget; never throws. It only enqueues.
 *   - `flush()` POSTs the current buffer. Failures fall back to
 *     `console.error` + ONE retry; the buffer is then dropped to bound
 *     memory growth. We deliberately do NOT keep retrying — a wedged
 *     sink must not turn into a process OOM.
 *   - `close()` flushes and clears the interval timer so node can exit.
 *
 * Threading: this runs on the main event loop (not a worker). We rely
 * on `globalThis.fetch` (Node 24+) and avoid blocking the loop with a
 * sync write path. Tests inject `fetch` to assert request bodies.
 */

/**
 * Build an OpenObserveConfig from process env, or null if disabled / unset.
 *
 * Centralises the env contract so service / harness / platform-agent-runtime
 * boot identically — they all read the same three vars and the same
 * `APP_LOG_OPENOBSERVE_DISABLED=1` kill-switch.
 *
 *   - `APP_LOG_OPENOBSERVE_DISABLED=1` → null (hard off, even with creds present)
 *   - missing `OPENOBSERVE_URL` or `OPENOBSERVE_AUTH` → null (soft off, dev default)
 *   - otherwise → `{ url, auth, job: OPENOBSERVE_JOB ?? jobDefault }`
 *
 * `jobDefault` lets each caller stamp its own job tag (e.g. "atoms-service",
 * "atoms-harness", "atoms-runtime") without forcing every deploy to set
 * OPENOBSERVE_JOB.
 */
export function getOpenObserveConfigFromEnv(jobDefault: string): OpenObserveConfig | null {
  if (process.env.APP_LOG_OPENOBSERVE_DISABLED === "1") return null;
  const url = process.env.OPENOBSERVE_URL;
  const auth = process.env.OPENOBSERVE_AUTH;
  if (!url || !auth) return null;
  return { url, auth, job: process.env.OPENOBSERVE_JOB || jobDefault };
}

export interface OpenObserveConfig {
  /** Full ingestion URL incl. token + stream, e.g. `http://host:5080/api/<token>/<stream>/_json`. */
  url: string;
  /** Base64-encoded `user:pass` (no "Basic " prefix — sink adds it). */
  auth: string;
  /** `job` field stamped on every record, e.g. `polymarket-weather`. */
  job: string;
  /** Flush when buffer reaches this size. Default 50. */
  batchSize?: number;
  /** Periodic flush cadence in ms. Default 5000. Set 0 to disable timer. */
  flushIntervalMs?: number;
  /** Override fetch (tests). Default `globalThis.fetch`. */
  fetch?: typeof fetch;
}

export interface OpenObserveEntry {
  /** Normalised level — OpenObserve column is a string, not a pino number. */
  level: "debug" | "info" | "warn" | "error";
  /** Job id — same as `config.job` for every record from this sink. */
  job: string;
  /** Human-readable message. */
  log: string;
  /** ISO 8601 timestamp. Omitted → server stamps on ingest. */
  ts?: string;
  /** Per-app correlation id (e.g. requesting user / agent id). */
  app_id?: string;
  /** Pipeline stage / category tag. */
  step?: string;
  /** Operation duration in ms. */
  duration_ms?: number;
  /** Error stack / message when level=error. */
  error?: string;
  /** Arbitrary structured bag, JSON-encoded (OpenObserve column is string). */
  metadata?: string;
}

type Entry = OpenObserveEntry;
type EntryInput = Omit<Entry, "job">;

const DEFAULT_BATCH = 50;
const DEFAULT_INTERVAL = 5000;

export class OpenObserveSink {
  private readonly url: string;
  private readonly authHeader: string;
  private readonly job: string;
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly fetchImpl: typeof fetch;

  private buffer: Entry[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  /** In-flight flush; serialises POSTs so close() can await the tail. */
  private inflight: Promise<void> = Promise.resolve();

  constructor(config: OpenObserveConfig) {
    this.url = config.url;
    this.authHeader = `Basic ${config.auth}`;
    this.job = config.job;
    this.batchSize = config.batchSize ?? DEFAULT_BATCH;
    this.flushIntervalMs = config.flushIntervalMs ?? DEFAULT_INTERVAL;
    const f = config.fetch ?? globalThis.fetch;
    if (typeof f !== "function") {
      throw new Error("OpenObserveSink: globalThis.fetch is unavailable — pass config.fetch explicitly (Node <18?).");
    }
    this.fetchImpl = f;
    if (this.flushIntervalMs > 0) {
      this.timer = setInterval(() => {
        // Periodic flush is best-effort.
        void this.flush();
      }, this.flushIntervalMs);
      // Don't keep the event loop alive just for this sink.
      const t = this.timer as { unref?: () => void };
      if (typeof t.unref === "function") t.unref();
    }
  }

  /**
   * Enqueue an entry. Synchronous + non-throwing. When the buffer hits
   * `batchSize` we kick off an async flush, but we don't await it — the
   * caller's hot path stays free of network latency.
   */
  send(entry: EntryInput): void {
    if (this.closed) return;
    this.buffer.push({ ...entry, job: this.job });
    if (this.buffer.length >= this.batchSize) {
      void this.flush();
    }
  }

  /**
   * POST whatever is currently buffered. Serialised behind `inflight` so
   * a burst of `send()` calls cannot fan out N concurrent requests
   * against the collector.
   */
  flush(): Promise<void> {
    const tail = this.inflight.then(() => this.doFlush());
    this.inflight = tail.catch(() => undefined);
    return tail;
  }

  private async doFlush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    const body = JSON.stringify(batch);

    const post = async () =>
      this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: this.authHeader,
        },
        body,
      });

    try {
      const res = await post();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return;
    } catch (err) {
      // Single retry — fresh socket, give the collector one more chance
      // (transient TLS / DNS hiccup). After that we drop the batch and
      // surface to stderr; the process must not OOM because of logs.
      try {
        const res = await post();
        if (res.ok) return;
        // eslint-disable-next-line no-console
        console.error(`[openobserve] flush retry got HTTP ${res.status}; dropping ${batch.length} entries`);
      } catch (err2) {
        // eslint-disable-next-line no-console
        console.error(`[openobserve] flush failed (retry): ${(err2 as Error).message}; dropped ${batch.length} entries (initial: ${(err as Error).message})`);
      }
    }
  }

  /**
   * Final flush + tear down the periodic timer. Call from a SIGTERM
   * handler or process `beforeExit` — otherwise the interval would keep
   * the event loop alive even without ref().
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.flush();
    // Wait for any tail that flush() may have chained after.
    await this.inflight;
  }
}

/* -------------------------------------------------------------------- */
/*  pino → OpenObserve adapter                                          */
/* -------------------------------------------------------------------- */

/**
 * Map a pino numeric level to the 4-bucket string OpenObserve stores.
 * Pino defaults: trace=10, debug=20, info=30, warn=40, error=50, fatal=60.
 * We collapse trace→debug and fatal→error since OpenObserve's `level`
 * column has only four canonical values across the platform.
 */
export function pinoLevelToOpenObserve(level: number): "debug" | "info" | "warn" | "error" {
  if (level <= 20) return "debug";
  if (level < 40) return "info";
  if (level < 50) return "warn";
  return "error";
}

interface PinoRecord {
  level: number;
  time?: number | string;
  msg?: string;
  err?: { stack?: string; message?: string } | string;
  error?: string;
  // bindings + extras land in arbitrary keys
  [key: string]: unknown;
}

const PINO_RESERVED = new Set(["level", "time", "msg", "pid", "hostname", "v", "err", "error"]);

/**
 * Convert a parsed pino record to the OpenObserve entry shape.
 *
 * Decisions:
 *   - `time` (epoch ms) → `ts` ISO 8601. We tolerate string time too
 *     since pino can be configured with `isoTime` (the rethink default).
 *   - `msg` → `log`. Empty falls back to "".
 *   - Reserved pino keys are stripped before we serialise the
 *     remainder into `metadata`. Empty metadata is omitted so the
 *     column stays sparse on dashboards.
 *   - `err.stack || err.message || err` is hoisted into the dedicated
 *     `error` column so OpenObserve can index it.
 *   - We pluck `app_id`, `step`, `duration_ms` from bindings when
 *     present so the typed columns light up — falling back to leaving
 *     them inside `metadata` if absent.
 */
export function pinoRecordToOpenObserve(record: PinoRecord): EntryInput {
  const entry: EntryInput = {
    level: pinoLevelToOpenObserve(record.level),
    log: typeof record.msg === "string" ? record.msg : "",
  };

  if (typeof record.time === "number") {
    entry.ts = new Date(record.time).toISOString();
  } else if (typeof record.time === "string") {
    entry.ts = record.time;
  }

  // Hoist known typed columns out of the record.
  if (typeof record.app_id === "string") entry.app_id = record.app_id;
  if (typeof record.step === "string") entry.step = record.step;
  if (typeof record.duration_ms === "number") entry.duration_ms = record.duration_ms;

  // Error column.
  const err = record.err ?? record.error;
  if (err) {
    if (typeof err === "string") {
      entry.error = err;
    } else if (typeof err === "object") {
      entry.error = err.stack ?? err.message ?? JSON.stringify(err);
    }
  }

  // Everything else → metadata JSON.
  const meta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (PINO_RESERVED.has(k)) continue;
    if (k === "app_id" || k === "step" || k === "duration_ms") continue;
    meta[k] = v;
  }
  if (Object.keys(meta).length > 0) {
    entry.metadata = JSON.stringify(meta);
  }

  return entry;
}

/**
 * Build a pino-compatible destination that funnels every record through
 * an `OpenObserveSink`. Each line pino writes is a JSON record; we
 * parse, convert, and enqueue. Parse failures are silently dropped —
 * pino-pretty rendered output can sneak in via shared streams and we
 * don't want a malformed line to take down logging.
 */
export function createPinoOpenObserveStream(sink: OpenObserveSink): {
  write: (chunk: string | Buffer) => boolean;
} {
  return {
    write(chunk: string | Buffer): boolean {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const line of text.split("\n")) {
        if (!line) continue;
        let parsed: PinoRecord;
        try {
          parsed = JSON.parse(line) as PinoRecord;
        } catch {
          continue;
        }
        if (typeof parsed.level !== "number") continue;
        sink.send(pinoRecordToOpenObserve(parsed));
      }
      return true;
    },
  };
}
