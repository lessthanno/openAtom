import { Sandbox } from "e2b";
import { STUDIO_SANDBOX_LEASE_MS } from "@/modules/app/studio-sandbox-lifetime";
import { randomBytes } from "node:crypto";
import { createSession, type SessionRecord } from "./e2b-sessions";
import { acquireSandbox, isWarmPoolReady } from "./sandbox-warm-pool";
import { ensureFreshStudioDatabaseBootstrap } from "./studio-db-bootstrap";
import { type AppRuntimeEnv } from "./runtime/environment";
import { type SseSend, log } from "./runtime/event-stream";

// E2B caps `Sandbox.create` `timeoutMs` (sandbox lifetime) at 1h on the
// default plan — exceeding it returns `400: Timeout cannot be greater than
// 1 hours`. Long builds extend their lifetime mid-flight via
// `sandbox.setTimeout()` rather than asking for >1h up front.

const E2B_MAX_TIMEOUT_MS = STUDIO_SANDBOX_LEASE_MS;

// Provider keys stay in the service. A sandbox runs model-written code, so it
// never receives them.

export async function createAppSandbox(
  env: AppRuntimeEnv,
  send: SseSend,
  opts: {
    sessionId?: string;
    userId?: string | null;
    buildSessionId?: string | null;
    state?: SessionRecord["state"];
  } = {}
): Promise<{ sandbox: Sandbox; session: SessionRecord } | null> {
  send({ phase: "creating-sandbox", message: "Starting sandbox..." });

  // D7 P4: prefer a pre-warmed sandbox so user-perceived cold-start drops
  // from 10-30s to <2s. Falls back to a fresh Sandbox.create when the pool
  // is empty or not initialised (e.g. dev / tests that skip prewarm).
  let sandbox: Sandbox;
  if (isWarmPoolReady()) {
    const acquired = await acquireSandbox();
    sandbox = acquired.sandbox;
    send({
      phase: "creating-sandbox",
      message: acquired.warm ? "Reusing pre-warmed sandbox..." : "Starting sandbox (pool empty, cold-creating)...",
    });
  } else {
    sandbox = await Sandbox.create(env.E2B_TEMPLATE_ID, {
      apiKey: env.E2B_API_KEY,
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
    });
  }
  const workDir = "/home/user/app";

  try {
    await ensureFreshStudioDatabaseBootstrap(sandbox, workDir);
  } catch (error) {
    log.error("[app-runtime] Studio database bootstrap preflight failed", error instanceof Error ? error.stack : undefined);
    send({ error: "Sandbox initialization failed its database safety check. Please retry." });
    await sandbox.kill().catch(() => {});
    return null;
  }

  send({ phase: "starting-preview", message: "Starting preview..." });

  await sandbox.commands.run("rm -f /tmp/preview-dev.log", {
    timeoutMs: 10_000,
    requestTimeoutMs: 15_000,
  });

  sandbox.commands
    .run("npm run dev > /tmp/preview-dev.log 2>&1", {
      cwd: workDir,
      background: true,
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: 30_000,
      envs: {
        DATABASE_URL: `pglite://${workDir}/pgdata`,
      },
    })
    .catch((e) => log.error("[app-runtime] preview bg error", e instanceof Error ? e.stack : undefined));

  const portOpen = await waitForPort(sandbox, 3000, 90, send);
  if (!portOpen) {
    const log = await sandbox.commands.run("tail -n 80 /tmp/preview-dev.log 2>/dev/null || echo '(no log)'", { timeoutMs: 5_000, requestTimeoutMs: 15_000 });
    send({
      error: "Preview failed to start (port 3000 still closed after 90s). Log:\n" + (log.stdout || "(empty)"),
    });
    await sandbox.kill().catch(() => {});
    return null;
  }

  const previewUrl = `https://${sandbox.getHost(3000)}`;
  const sessionId = opts.sessionId ?? "s_" + randomBytes(8).toString("hex");
  const session = await createSession({
    sessionId,
    sandboxId: sandbox.sandboxId,
    previewUrl,
    workDir,
    ...(opts.userId ? { userId: opts.userId } : {}),
    ...(opts.buildSessionId ? { buildSessionId: opts.buildSessionId } : {}),
    ...(opts.state ? { state: opts.state } : {}),
  });

  send({
    phase: "session-ready",
    sessionId,
    previewUrl,
    turn: 0,
    message: "Sandbox ready.",
  });

  return { sandbox, session };
}

export async function reconnectAppSandbox(env: AppRuntimeEnv, session: SessionRecord, send: SseSend): Promise<Sandbox | null> {
  try {
    const sandbox = await Sandbox.connect(session.sandboxId, {
      apiKey: env.E2B_API_KEY,
    });
    send({
      phase: "session-ready",
      sessionId: session.sessionId,
      previewUrl: session.previewUrl,
      turn: session.turnCount,
      message: "Session resumed.",
    });
    return sandbox;
  } catch {
    // Callers now decide what to do on expiry — some want to auto-recreate
    // from a snapshot (deploySse, buildSse w/ restoreFromSid), others will
    // surface their own error. Used to auto-emit `{error}` here, but that
    // short-circuited the recovery paths; we stay silent.
    return null;
  }
}

/**
 * Detect undici/Node network-level transport errors that happen BEFORE the
 * request ever reaches the sandbox — DNS, TCP connect, TLS handshake,
 * socket-hangup mid-headers. Safe to retry because no command has run yet.
 * Deliberately conservative: we don't match post-exec failures (those surface
 * as exitCode-bearing errors and must not be silently retried).
 */

export function isTransientFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message ?? "";
  if (msg === "fetch failed") return true;
  if (/ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(msg)) {
    return true;
  }
  // E2B SDK surfaces its own per-request deadline as `[deadline_exceeded]`.
  // It fires when an E2B control-plane call (files.write/read, commands.run)
  // exceeds `requestTimeoutMs` — almost always a transient network blip on a
  // sandbox that is otherwise healthy. Treat it like any other transport flake
  // so retryTransient can give it another shot before bubbling up.
  if (/\[deadline_exceeded\]/i.test(msg)) return true;
  // undici wraps the underlying cause; peek at it when present.
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) return isTransientFetchError(cause);
  return false;
}

/**
 * Retry a pre-command E2B network call with exponential backoff when the
 * Node fetch transport itself fails (see `isTransientFetchError`). Anything
 * else — auth errors, exit codes, command-level timeouts — is rethrown on
 * the first try so we don't mask real failures or duplicate non-idempotent
 * side effects.
 */

export async function retryTransient<T>(fn: () => Promise<T>, opts: { attempts?: number; label?: string } = {}): Promise<T> {
  const attempts = opts.attempts ?? 3;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransientFetchError(err)) throw err;
      lastErr = err;
      if (i < attempts - 1) {
        const delay = 500 * Math.pow(2, i);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  // Preserve the original Error object so stack/cause survive; the caller
  // typically tags it with a phase prefix before surfacing to the user.
  throw lastErr;
}

export async function runCaptured(
  sandbox: Sandbox,
  cmd: string,
  opts: Parameters<Sandbox["commands"]["run"]>[1] = {}
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return retryTransient(async () => {
    try {
      const res = await sandbox.commands.run(cmd, {
        ...opts,
        background: false,
      });
      return {
        exitCode: res.exitCode ?? 0,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
      };
    } catch (err: any) {
      if (err && typeof err.exitCode === "number") {
        return {
          exitCode: err.exitCode,
          stdout: err.stdout ?? "",
          stderr: err.stderr ?? "",
        };
      }
      throw err;
    }
  });
}

async function waitForPort(sandbox: Sandbox, port: number, maxSeconds: number, send: SseSend): Promise<boolean> {
  for (let i = 0; i < maxSeconds; i++) {
    const check = await sandbox.commands.run(`bash -c '(exec 3<>/dev/tcp/localhost/${port}) 2>/dev/null && echo OPEN || echo CLOSED'`, {
      timeoutMs: 5_000,
      requestTimeoutMs: 15_000,
    });
    if ((check.stdout || "").trim() === "OPEN") return true;
    await new Promise((r) => setTimeout(r, 1000));
    if (i === 15 || i === 30 || i === 60) {
      const log = await sandbox.commands.run("tail -n 5 /tmp/preview-dev.log 2>/dev/null || echo '(no log yet)'", { timeoutMs: 5_000, requestTimeoutMs: 15_000 });
      const tail = (log.stdout || "").trim().slice(-200);
      send({
        phase: "starting-preview",
        message: `Preview starting... ${i}s${tail ? "\n" + tail : ""}`,
      });
    }
  }
  return false;
}

export function shellEscape(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export type { SseSend } from "./runtime/event-stream";
export { DEFAULT_FLY_REGION } from "./runtime/environment";
export { DEFAULT_FLY_PUBLIC_APPS_DOMAIN } from "./runtime/environment";
export type { AppRuntimeEnv } from "./runtime/environment";
export { DEFAULT_ANTHROPIC_SONNET_MODEL } from "./runtime/environment";
export { DEFAULT_ANTHROPIC_HAIKU_MODEL } from "./runtime/environment";
export { buildFlyAppPublicUrl } from "./runtime/environment";
export { rewriteFlyDevUrl } from "./runtime/environment";
export { AppRuntimeError } from "./runtime/environment";
export { loadAppRuntimeEnv } from "./runtime/environment";
export { assertFlyEnv } from "./runtime/environment";
export type { ClaudeEventForwardState } from "./runtime/event-stream";
export { sseStream } from "./runtime/event-stream";
export { SSE_HEADERS } from "./runtime/event-stream";
