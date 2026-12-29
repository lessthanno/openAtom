import { transportVerdict } from "../confirmed-transport";
import type Anthropic from "@anthropic-ai/sdk";
import { generateStudioModelMessage, type AnthropicLikeMessageParam, type AnthropicLikeTool } from "@atoms-demo/harness";
import type { AppRuntimeEnv, SseSend } from "../app-runtime";
import { FIVE_HOURS_MS, type ClaudeAnthropicTransportConfig, type StudioResponseLanguage, studioProgressMessage, MAX_TOKENS_PER_TURN } from "./agent-settings";
import { bindDistributedCancellationToAbortController, ClaudeRequestCancelledError } from "./cancellation";

/** Per-request timeout for a single anthropic.messages.create call.
 *  Long app builds can run for hours across OpenRouter and E2B tools. */

const PER_REQUEST_TIMEOUT_MS = FIVE_HOURS_MS;

const CLAUDE_REQUEST_RETRY_ATTEMPTS = 3;

const CLAUDE_REQUEST_RETRY_BASE_DELAY_MS = 1_500;

export function studioPromptCacheRequestPatch(isOpenRouter: boolean): { cache_control?: { type: "ephemeral" } } {
  return isOpenRouter ? { cache_control: { type: "ephemeral" } } : {};
}

export function shouldUseStudioPromptCache(transport: Pick<ClaudeAnthropicTransportConfig, "baseURL">): boolean {
  return transport.baseURL.includes("openrouter.ai");
}

export function resolveClaudeAnthropicTransport(env: AppRuntimeEnv): ClaudeAnthropicTransportConfig {
  return {
    apiKey: env.ANTHROPIC_AUTH_TOKEN,
    baseURL: env.ANTHROPIC_BASE_URL,
    defaultHeaders: {},
    retryAttempts: CLAUDE_REQUEST_RETRY_ATTEMPTS,
  };
}

interface ClaudeMessageRetryParams {
  generate: typeof generateStudioModelMessage;
  transport: ClaudeAnthropicTransportConfig;
  model: string;
  systemPrompt: string;
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  turn: number;
  agentKey: string;
  /** Capitalized user-facing role name (Coder / Engineer / Planner / QA …). */
  displayName: string;
  turnStartedAt: number;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  send: SseSend;
  responseLanguage: StudioResponseLanguage;
  retryAttempts: number;
  defaultHeaders?: Record<string, string>;
  enablePromptCache: boolean;
  isCancellationRequested?: () => Promise<boolean>;
}

export async function createClaudeMessageWithRetry(params: ClaudeMessageRetryParams): Promise<{ message: Anthropic.Message; generationId: string | null }> {
  let lastError: unknown;
  const retryAttempts = Math.max(1, params.retryAttempts);

  for (let attempt = 1; attempt <= retryAttempts; attempt++) {
    const abort = new AbortController();
    const cancellation = bindDistributedCancellationToAbortController(abort, params.isCancellationRequested);
    const reqTimer = setTimeout(() => {
      params.log(`turn ${params.turn} ✗ per-request timeout (${PER_REQUEST_TIMEOUT_MS}ms), aborting`, { attempt });
      abort.abort();
    }, PER_REQUEST_TIMEOUT_MS);

    const heartbeat = setInterval(() => {
      const waitedMs = Date.now() - params.turnStartedAt;
      params.log(`turn ${params.turn} … waiting`, { waitedMs, attempt });
      params.send({
        phase: "invoking-claude",
        message: studioProgressMessage(params.responseLanguage, "waiting", { elapsedSeconds: Math.round(waitedMs / 1000) }),
      });
    }, 5_000);

    try {
      if (attempt > 1) {
        params.send({
          phase: "invoking-claude",
          message: studioProgressMessage(params.responseLanguage, "retrying", { attempt, maxAttempts: retryAttempts }),
        });
      }

      const requestHeaders = buildClaudeRequestHeaders(params.defaultHeaders);
      const generated = await params.generate({
        transport: {
          apiKey: params.transport.apiKey,
          baseURL: params.transport.baseURL,
          defaultHeaders: params.transport.defaultHeaders,
          requestHeaders,
          maxRetries: 0,
        },
        model: params.model,
        system: params.systemPrompt,
        messages: params.messages as AnthropicLikeMessageParam[],
        tools: params.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.input_schema as Record<string, unknown>,
        })) satisfies AnthropicLikeTool[],
        maxTokens: MAX_TOKENS_PER_TURN,
        signal: abort.signal,
      });

      return {
        message: generated.message as unknown as Anthropic.Message,
        generationId: generated.generationId,
      };
    } catch (err) {
      if (cancellation.cancelled()) throw new ClaudeRequestCancelledError();
      lastError = err;
      const e = err as { name?: string; message?: string; status?: number; code?: string };
      const retryable = isRetryableClaudeRequestError(e);
      params.log(`turn ${params.turn} ✗ messages.create attempt failed`, {
        attempt,
        retryable,
        name: e?.name,
        message: e?.message,
        status: e?.status,
        code: e?.code,
      });

      if (!retryable || attempt >= retryAttempts) {
        throw err;
      }

      const delayMs = CLAUDE_REQUEST_RETRY_BASE_DELAY_MS * attempt;
      params.send({
        phase: "invoking-claude",
        message: studioProgressMessage(params.responseLanguage, "network-retry", { retryDelaySeconds: Math.round(delayMs / 1000) }),
      });
      await sleep(delayMs);
    } finally {
      clearTimeout(reqTimer);
      clearInterval(heartbeat);
      await cancellation.stop();
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function isRetryableClaudeRequestError(err: { name?: string; message?: string; status?: number; code?: string }): boolean {
  if (!err) return false;
  const verdict = transportVerdict(err);
  if (verdict === "stop") return false;
  if (verdict === "retry") return true;
  if (err.status && [408, 425, 502, 503, 504].includes(err.status)) {
    return true;
  }

  const text = `${err.name ?? ""} ${err.code ?? ""} ${err.message ?? ""}`.toLowerCase();
  return [
    "invalid response body",
    "fetch failed",
    "decryption failed",
    "bad record mac",
    "ssl routines",
    "tls",
    "econnreset",
    "etimedout",
    "epipe",
    "socket hang up",
    "other side closed",
    "terminated",
    "und_err",
  ].some((needle) => text.includes(needle));
}

export function isClaudeProviderUnavailableError(error: string | { name?: string; message?: string; status?: number; code?: string }): boolean {
  const status = typeof error === "string" ? undefined : error.status;
  if (status && [401, 402, 429, 502, 503, 504].includes(status)) return true;

  const text = typeof error === "string" ? error : `${error.name ?? ""} ${error.code ?? ""} ${error.message ?? ""}`;
  return /\b(?:API Error:\s*)?(?:401|402|429|502|503|504)\b|authentication_error|invalid_token|API key (?:expired|invalid)|GATEWAY_UNAVAILABLE|UPSTREAM_(?:PROVIDER_ERROR|RATE_LIMITED|UNAVAILABLE|TIMEOUT)/i.test(
    text
  );
}

function buildClaudeRequestHeaders(defaultHeaders: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!defaultHeaders || Object.keys(defaultHeaders).length === 0) return undefined;
  return { ...defaultHeaders };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
