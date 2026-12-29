/**
 * Claude CLI runner — shared by the V1 orchestrator and the V2 Planner.
 *
 * Streams stdout tokens + synthetic boot events so the caller can show
 * "Booting Claude CLI…" and "Waiting for model response…" during the
 * cold-start window.
 */

import { spawn } from "child_process";
import type { StudioResponseLanguage } from "../studio/response-language";
import { createLogger, getOpenObserveConfigFromEnv } from "@atoms-demo/logger";

const log = createLogger({
  name: "harness-claude-cli",
  openobserve: getOpenObserveConfigFromEnv("harness") ?? false,
});

export type RunEvent =
  | { kind: "token"; text: string }
  | { kind: "boot"; text: string }
  // Extended thinking. Only the SDK runner emits these; the CLI path ignores
  // them. Streamed as tokens so the UI can surface thought progress live,
  // with a final `thinking_end` carrying the total duration so ThinkingBlock
  // can render "Thought for Ns" once reasoning finishes.
  | { kind: "thinking"; text: string }
  | { kind: "thinking_end"; durationMs: number }
  // parseChunk currently never produces these; they exist so orchestrator's
  // tool-event UI paths type-check. If / when we wire tool_use / tool_result
  // parsing back in, the existing orchestrator branches will start firing.
  | {
      kind: "tool_start";
      id: string;
      name: string;
      summary?: string;
      input?: unknown;
    }
  | {
      kind: "tool_end";
      id: string;
      name: string;
      isError: boolean;
      resultText?: string;
    }
  /**
   * Emitted ONCE per OpenRouter / Anthropic call as soon as the response
   * arrives, carrying the upstream `x-openrouter-generation-id` (or null
   * for non-OpenRouter providers). The consumer (service) writes a
   * PENDING `llm_charges` row from this so cost survives client refresh
   * / SSE drop. Harness itself doesn't read this back.
   */
  | { kind: "llm_call"; generationId: string | null };

export interface RunClaudeOptions {
  responseLanguage?: StudioResponseLanguage;
  /** Cooperative cancellation probe supplied by the service turn runtime. */
  isCancellationRequested?: () => boolean | Promise<boolean>;
  /** Claude model override (e.g. "claude-haiku-4-5"). Defaults to CLI default. */
  model?: string;
  /**
   * Leading slice of `systemPrompt` that should be wrapped in an Anthropic
   * `cache_control: { type: "ephemeral" }` block by the SDK runner. The CLI
   * runner ignores this — `claude -p` exposes no cache-control hook, so the
   * whole prompt just rides as-is. Intended for the skill-injected prefix
   * shared across every designer call (saves ~90% of prefill on repeats).
   */
  cacheablePrefix?: string;
  /**
   * Exact uploaded attachment URLs this run may read through FetchUrl.
   * Empty or undefined keeps the runner text-only.
   */
  allowedFetchUrls?: string[];
  /**
   * Uploaded image attachments that should be sent as vision input blocks.
   * The SDK runner fetches and base64-encodes these; the CLI runner ignores them.
   */
  imageAttachments?: Array<{
    name: string;
    url: string;
    contentType?: string;
  }>;
  /**
   * Optional Anthropic-compatible transport injected by service-side callers.
   * This keeps harness provider-agnostic while allowing the service LLM Gateway
   * to own auth, reserve, audit, and billing.
   */
  anthropicTransport?: {
    apiKey: string;
    baseURL?: string;
    defaultHeaders?: Record<string, string>;
    requestHeaders?: Record<string, string>;
    maxRetries?: number;
  };
}

/**
 * Thrown when the Claude CLI sub-process fails in a way the caller should
 * stop on (auth failure, quota exhausted, CLI missing). Orchestrator maps
 * this to a single user-facing error and halts the roster — silently
 * falling back to the next persona would just replay the same failure.
 */
export class ClaudeCliError extends Error {
  readonly reason: "auth" | "quota" | "cli_missing" | "cancelled" | "generic";
  constructor(reason: ClaudeCliError["reason"], message: string) {
    super(message);
    this.name = "ClaudeCliError";
    this.reason = reason;
  }
}

function debugClaude(message: string, extra?: Record<string, unknown>): void {
  if (process.env.HARNESS_DEBUG_CLAUDE !== "1") return;
  // stderr so the service's sandbox runner forwards it as `harnessWarn`.
  log.error(extra ?? {}, message);
}

// Hard wall-clock guard — if the CLI is spawned but never emits an
// assistant token (provider blackhole, or the model decided to enter a
// tool loop we didn't expect), bail out after this many ms instead of
// hanging for the SSE timeout. Generous enough to let a cold sonnet call
// think, tight enough to fail fast on real stalls.
const CLAUDE_FIRST_TOKEN_WALL_MS = 3 * 60 * 1000;

function classifyFailure(raw: string): ClaudeCliError["reason"] | null {
  const s = raw.toLowerCase();
  if (
    s.includes("invalid bearer token") ||
    s.includes("authentication_error") ||
    s.includes("failed to authenticate") ||
    s.includes("invalid api key") ||
    s.includes("401") ||
    s.includes("please run `claude login`") ||
    s.includes("not logged in")
  )
    return "auth";
  if (s.includes("quota") || s.includes("insufficient credit") || s.includes("rate limit") || s.includes("402")) return "quota";
  if (s.includes("command not found") || s.includes("enoent") || s.includes("spawn claude")) return "cli_missing";
  return null;
}

export async function* runClaude(userPrompt: string, systemPrompt: string, options: RunClaudeOptions = {}): AsyncGenerator<RunEvent> {
  const env = { ...process.env };

  if (await options.isCancellationRequested?.()) {
    throw new ClaudeCliError("cancelled", "Studio turn cancelled");
  }

  // Default: use the developer's local `claude login` OAuth session so the
  // full flow can be tested against Anthropic directly (no OpenRouter
  // credit needed). Strip any env vars that would route the CLI elsewhere.
  //
  // Opt in to OpenRouter by setting HARNESS_CLAUDE_VIA_OPENROUTER=1 — that
  // preserves ANTHROPIC_BASE_URL / ANTHROPIC_API_KEY so the CLI forwards
  // requests to api.openrouter.ai. The historical misspelling remains a
  // fallback for deployed environments during migration.
  const viaOpenRouter = process.env.HARNESS_CLAUDE_VIA_OPENROUTER === "1";
  if (!viaOpenRouter) {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_BASE_URL;
  }
  delete env.ANTHROPIC_MODEL;

  yield { kind: "boot", text: options.responseLanguage === "Chinese" ? "正在启动…" : "Starting…" };

  // `--tools ""` disables all built-in tools. Every caller of runClaude
  // (planner / designer / eng / qa) is a pure text-generation persona —
  // they must not write files or run bash. With tools enabled, sonnet
  // would read the sandbox + edit code + re-run the dev server (45-60s of
  // tool_use JSON we never parse), which looked like "CLI stalled before
  // first token" and also produced garbage eng output ("TypeScript passes,
  // HTTP 200...") instead of the required SKILL.md.
  // Actual code-writing is done by a separate code path (runClaudeTurn
  // inside the app service), not by runClaude.
  const args = ["-p", userPrompt, "--append-system-prompt", systemPrompt, "--output-format", "stream-json", "--verbose", "--tools", ""];
  if (options.model) {
    args.push("--model", options.model);
  }

  let child;
  try {
    child = spawn("claude", args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
  } catch (err) {
    throw new ClaudeCliError("cli_missing", `Claude CLI not launchable: ${(err as Error).message}`);
  }
  const spawnedAt = Date.now();
  debugClaude("spawn", {
    pid: child.pid ?? null,
    model: options.model ?? "default",
  });

  const decoder = new TextDecoder();
  let stderrBuf = "";
  let stdoutErrorText = "";
  const stderrQueue: string[] = [];
  child.stderr.on("data", (d: Buffer) => {
    const text = d.toString();
    stderrBuf += text;
    debugClaude("stderr", {
      pid: child.pid ?? null,
      bytes: d.length,
      sample: text.trim().slice(0, 160),
    });
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) stderrQueue.push(trimmed.slice(0, 140));
    }
  });
  child.on("exit", (code, signal) => {
    debugClaude("exit", { pid: child.pid ?? null, code, signal });
  });
  child.on("close", (code, signal) => {
    debugClaude("close", { pid: child.pid ?? null, code, signal });
  });

  // Spawn errors (PATH lookup failure) fire asynchronously; surface them
  // so the caller sees "cli_missing" instead of a silent empty stream.
  // Use an object wrapper — TS won't narrow an object property across the
  // closure boundary the way it narrows a plain `let` back to `null`.
  const spawnErrorBox: { err: Error | null } = { err: null };
  child.on("error", (e) => {
    spawnErrorBox.err = e;
  });

  let jsonLineBuf = "";
  let tokenCount = 0;
  // Capture the first ~1.5KB of raw stdout so we can see exactly what the
  // CLI sent when it hangs (init event usually carries model / provider).
  let rawStdoutHead = "";
  // Record the sequence of event types we saw — diagnostic signal when we
  // stall (e.g. just ["system"] = CLI opened but model never streamed).
  const eventTypesSeen: string[] = [];
  const parseChunk = (chunk: Buffer): string[] => {
    jsonLineBuf += decoder.decode(chunk, { stream: true });
    if (rawStdoutHead.length < 1500) {
      rawStdoutHead = (rawStdoutHead + chunk.toString("utf8")).slice(0, 1500);
    }
    const out: string[] = [];
    let nl = jsonLineBuf.indexOf("\n");
    while (nl >= 0) {
      const line = jsonLineBuf.slice(0, nl).trim();
      jsonLineBuf = jsonLineBuf.slice(nl + 1);
      if (line) {
        try {
          const ev = JSON.parse(line);
          if (typeof ev.type === "string") {
            const tag = ev.subtype ? `${ev.type}:${ev.subtype}` : ev.type;
            if (eventTypesSeen[eventTypesSeen.length - 1] !== tag) {
              eventTypesSeen.push(tag);
            }
          }
          if (ev.type === "assistant" && ev.message?.content) {
            for (const block of ev.message.content) {
              if (block?.type === "text" && typeof block.text === "string") {
                out.push(block.text);
              }
            }
          } else if (ev.type === "error" || (ev.type === "result" && ev.is_error) || ev.subtype === "error") {
            // Claude CLI surfaces upstream API errors as `type:"error"` /
            // `type:"result", is_error:true` JSON events. Capture them so
            // the post-exit classifier can decide whether it was auth /
            // quota / generic.
            const msg =
              typeof ev.message === "string"
                ? ev.message
                : typeof ev.error === "string"
                  ? ev.error
                  : typeof ev.result === "string"
                    ? ev.result
                    : JSON.stringify(ev);
            stdoutErrorText += msg + "\n";
          }
        } catch {
          // ignore malformed
        }
      }
      nl = jsonLineBuf.indexOf("\n");
    }
    return out;
  };

  // Wait for the child to fully exit so we can read the final exit code
  // AND any trailing stderr/stdout. Without this, auth failures that
  // happen after a clean "assistant" turn exit 0 but still emit the
  // error JSON; conversely, non-zero exits with empty stdout mean the
  // CLI never got past auth.
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });

  let exited = false;
  try {
    const stdoutIter = child.stdout[Symbol.asyncIterator]();
    let firstToken = false;
    let waitingHintEmitted = false;
    let pendingStdout: Promise<{ kind: "stdout"; r: IteratorResult<Buffer> }> | null = null;
    while (true) {
      if (await options.isCancellationRequested?.()) {
        throw new ClaudeCliError("cancelled", "Studio turn cancelled");
      }
      while (stderrQueue.length) yield { kind: "boot", text: stderrQueue.shift()! };
      if (!pendingStdout) {
        pendingStdout = stdoutIter.next().then((r) => ({ kind: "stdout" as const, r }));
      }
      const race = await Promise.race([pendingStdout, new Promise<{ kind: "tick" }>((resolve) => setTimeout(() => resolve({ kind: "tick" }), 1000))]);
      if (race.kind === "tick") {
        if (await options.isCancellationRequested?.()) {
          throw new ClaudeCliError("cancelled", "Studio turn cancelled");
        }
        const wallClockMs = Date.now() - spawnedAt;
        // Hard wall-clock bail: provider never emitted a real assistant
        // token (nor an error event — those would be in stdoutErrorText
        // and the post-exit classifier handles them). Break out with a
        // generic error so the caller can retry / fail over instead of
        // hanging for the SSE timeout.
        if (!firstToken && wallClockMs > CLAUDE_FIRST_TOKEN_WALL_MS) {
          const stderrTail = stderrBuf.trim().slice(-260);
          debugClaude("first-token-wall-timeout", {
            pid: child.pid ?? null,
            waitedMs: wallClockMs,
            stderrTail,
            stdoutErrorSample: stdoutErrorText.slice(0, 200),
            eventTypesSeen,
            rawStdoutHead,
            userPromptBytes: Buffer.byteLength(userPrompt, "utf8"),
            systemPromptBytes: Buffer.byteLength(systemPrompt, "utf8"),
          });
          throw new ClaudeCliError(
            "generic",
            `Claude CLI stalled ${Math.round(CLAUDE_FIRST_TOKEN_WALL_MS / 1000)}s before first assistant token` +
              (stderrTail ? ` | stderr tail: ${stderrTail}` : "") +
              ` | events: ${eventTypesSeen.join(",") || "(none)"}`
          );
        }
        // Heartbeat: prove the loop is alive so debugging "where did it
        // stop" is possible without instrumenting every iteration.
        if (!firstToken && wallClockMs > 10_000 && wallClockMs % 15_000 < 1_100) {
          debugClaude("tick-heartbeat", {
            pid: child.pid ?? null,
            wallClockMs,
            firstToken,
          });
        }
        if (!firstToken && !waitingHintEmitted) {
          waitingHintEmitted = true;
          debugClaude("waiting-hint", { pid: child.pid ?? null });
          yield { kind: "boot", text: options.responseLanguage === "Chinese" ? "正在等待回复…" : "Waiting for response…" };
        }
        continue;
      }
      pendingStdout = null;
      const { done, value } = race.r;
      if (done) break;
      const chunk = value as Buffer;
      if (chunk.length > 0) {
        debugClaude("stdout", { pid: child.pid ?? null, bytes: chunk.length });
      }
      for (const text of parseChunk(chunk)) {
        firstToken = true;
        tokenCount += text.length;
        yield { kind: "token", text };
      }
    }
    // Drain any remaining JSON lines after stdout closed.
    const flushed = decoder.decode();
    if (flushed) jsonLineBuf += flushed;
    exited = true;
  } finally {
    if (!exited) child.kill("SIGTERM");
  }

  const exit = await exitPromise;

  // Classify outcomes in priority order. Anything resembling auth or
  // quota failure is raised even if the process exited 0 — the orchestrator
  // must stop instead of running downstream personas that would hit the
  // same wall.
  if (spawnErrorBox.err) {
    const reason = classifyFailure(spawnErrorBox.err.message) ?? "cli_missing";
    throw new ClaudeCliError(reason, spawnErrorBox.err.message);
  }
  const combined = `${stdoutErrorText}\n${stderrBuf}`;
  const reason = classifyFailure(combined);
  if (reason) {
    throw new ClaudeCliError(reason, combined.trim().slice(0, 500));
  }
  if (exit.code != null && exit.code !== 0 && tokenCount === 0) {
    throw new ClaudeCliError("generic", `Claude CLI exited ${exit.code} with no output. stderr: ${stderrBuf.slice(-400)}`);
  }
}
