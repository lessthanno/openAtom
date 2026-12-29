import { ClaudeCliError, type RunClaudeOptions, type RunEvent } from "./claude-cli";
import {
  getOpenRouterGenerationId as readOpenRouterGenerationId,
  resolveGenkitApiKey,
  streamStudioModelMessage,
  type AnthropicLikeContentBlock,
  type AnthropicLikeMessage,
  type AnthropicLikeMessageParam,
  type GenkitTransport,
} from "./genkit-runtime";
import { log, monitorCancellation, TURN_CANCELLED_ABORT_REASON } from "./claude/cancellation";
import { buildUserContent, FETCH_URL_TOOL, getToolInputUrl, fetchAllowedUrl } from "./claude/grounding";

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

const PER_REQUEST_TIMEOUT_MS = FIVE_HOURS_MS;

const MAX_OUTPUT_TOKENS = 8_192;

const GATEWAY_STREAM_MAX_ATTEMPTS = 2;

const GATEWAY_STREAM_RETRY_DELAY_MS = 1_000;

function classifyFailure(raw: string): ClaudeCliError["reason"] | null {
  const s = raw.toLowerCase();
  if (
    s.includes("invalid bearer token") ||
    s.includes("authentication_error") ||
    s.includes("failed to authenticate") ||
    s.includes("invalid api key") ||
    /\b401\b/.test(s) ||
    s.includes("unauthorized")
  )
    return "auth";
  if (s.includes("quota") || s.includes("insufficient credit") || s.includes("rate limit") || /\b(?:402|429)\b/.test(s)) return "quota";
  return null;
}

function gatewayFailureText(error: unknown, seen = new Set<unknown>()): string {
  if (typeof error === "string") return error;
  if (!error || typeof error !== "object" || seen.has(error)) return "";
  if (seen.size >= 16) return "invalid request";
  seen.add(error);
  const e = error as Record<string, unknown>;
  const details = [e.status, e.statusCode, e.code, e.name, e.message, e.type, e.reason]
    .filter(v => typeof v === "string" || typeof v === "number");
  const nested = [e.cause, e.error, e.response, ...(Array.isArray(e.errors) ? e.errors : [])];
  return [...details, ...nested.map(value => gatewayFailureText(value, seen))].join(" ");
}

function isTransientGatewayStreamFailure(error: unknown): boolean {
  if ((error as { generationStarted?: boolean } | null)?.generationStarted) return false;
  const text = gatewayFailureText(error);
  if (classifyFailure(text) || /\b(?:401|402|403|429)\b|authenticat|api[_ -]?key|invalid[_ -]?token|credit|rate[_ -]?limit|quota|billing|balance|budget|cancel|permission|forbidden|too many requests|abort|invalid[_ -]?request|bad request/i.test(text)) return false;
  return /\b(?:408|425|502|503|504)\b|UPSTREAM_(?:UNAVAILABLE|TIMEOUT)|GATEWAY_UNAVAILABLE|fetch failed|ECONNRESET|socket hang up|\b(?:EPIPE|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)\b|other side closed/i.test(text);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveModelAlias(model?: string): string {
  if (!model || model === "sonnet") {
    return process.env.ANTHROPIC_DEFAULT_SONNET_MODEL ?? "anthropic/claude-sonnet-4.6";
  }
  if (model === "haiku") {
    return process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL ?? "anthropic/claude-haiku-4.5";
  }
  if (model === "opus") {
    return process.env.ANTHROPIC_DEFAULT_OPUS_MODEL ?? "anthropic/claude-opus-4.1";
  }
  return model;
}

function getApiKey(): string {
  return resolveGenkitApiKey();
}

export function getOpenRouterGenerationId(headers: Headers): string | null {
  return readOpenRouterGenerationId(headers);
}

function extractText(message: AnthropicLikeMessage): string {
  return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

function resolveTransport(options: RunClaudeOptions, apiKey: string): GenkitTransport {
  const injected = options.anthropicTransport;
  return {
    apiKey,
    ...(injected?.baseURL || process.env.ANTHROPIC_BASE_URL ? { baseURL: injected?.baseURL ?? process.env.ANTHROPIC_BASE_URL } : {}),
    ...(injected?.defaultHeaders ? { defaultHeaders: injected.defaultHeaders } : {}),
    ...(injected?.requestHeaders ? { requestHeaders: injected.requestHeaders } : {}),
    ...(typeof injected?.maxRetries === "number" ? { maxRetries: injected.maxRetries } : {}),
  };
}

export async function* runClaudeSdk(userPrompt: string, systemPrompt: string, options: RunClaudeOptions = {}): AsyncGenerator<RunEvent> {
  if (await options.isCancellationRequested?.()) {
    throw new ClaudeCliError("cancelled", "Studio turn cancelled");
  }
  const transport = options.anthropicTransport;
  const apiKey = transport?.apiKey ?? getApiKey();
  if (!apiKey) {
    throw new ClaudeCliError("auth", "Anthropic/OpenRouter API key missing (`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, or `OPENROUTER_API_KEY`).");
  }

  const model = resolveModelAlias(options.model);
  const genkitTransport = resolveTransport(options, apiKey);

  log.debug(
    {
      apiKeyLen: apiKey.length,
      baseURL: genkitTransport.baseURL ?? "(openrouter default)",
      model,
      hasCachePrefix: !!options.cacheablePrefix,
      cachePrefixLen: options.cacheablePrefix?.length ?? 0,
      usesInjectedTransport: Boolean(transport),
      runtime: "genkit",
    },
    "genkit-openrouter-call"
  );

  const zh = options.responseLanguage === "Chinese";
  yield { kind: "boot", text: zh ? "正在思考…" : "Thinking…" };

  const prefix = options.cacheablePrefix;
  const system = prefix && prefix.length > 0 && systemPrompt.startsWith(prefix) ? `${prefix}${systemPrompt.slice(prefix.length)}` : systemPrompt;

  const allowedFetchUrls = new Set(options.allowedFetchUrls ?? []);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort("request-timeout"), PER_REQUEST_TIMEOUT_MS);
  const stopCancellationMonitor = monitorCancellation(options, abort);
  const assertNotCancelled = async (): Promise<void> => {
    if (abort.signal.reason === TURN_CANCELLED_ABORT_REASON || (await options.isCancellationRequested?.())) {
      throw new ClaudeCliError("cancelled", "Studio turn cancelled");
    }
  };
  let userContent: AnthropicLikeMessageParam["content"];
  try {
    userContent = await buildUserContent(userPrompt, options, abort.signal);
    await assertNotCancelled();
  } catch (error) {
    stopCancellationMonitor();
    clearTimeout(timer);
    if ((error as { name?: string })?.name === "AbortError" && abort.signal.reason === TURN_CANCELLED_ABORT_REASON) {
      throw new ClaudeCliError("cancelled", "Studio turn cancelled");
    }
    throw error;
  }

  const runStream = async function* (
    messages: AnthropicLikeMessageParam[],
    tools: (typeof FETCH_URL_TOOL)[] | undefined,
    onOutput: (text: boolean) => void
  ): AsyncGenerator<RunEvent, AnthropicLikeMessage> {
    await assertNotCancelled();
    let thinkingStartedAt: number | null = null;
    let thinkingEnded = false;
    const stream = streamStudioModelMessage({
      transport: genkitTransport,
      model,
      system,
      messages,
      tools,
      maxTokens: MAX_OUTPUT_TOKENS,
      signal: abort.signal,
    });
    let result: { message: AnthropicLikeMessage; generationId: string | null } | undefined;
    while (true) {
      const next = await stream.next();
      if (next.done) {
        result = next.value;
        break;
      }
      if (next.value.kind !== "token" || next.value.text) onOutput(next.value.kind === "token");
      if (next.value.kind === "thinking") {
        if (thinkingStartedAt === null) thinkingStartedAt = Date.now();
        yield { kind: "thinking", text: next.value.text };
      } else if (next.value.kind === "token") {
        if (thinkingStartedAt !== null && !thinkingEnded) {
          thinkingEnded = true;
          yield { kind: "thinking_end", durationMs: Date.now() - thinkingStartedAt };
        }
        if (next.value.text) {
          yield { kind: "token", text: next.value.text };
        }
      }
    }
    if (thinkingStartedAt !== null && !thinkingEnded) {
      yield { kind: "thinking_end", durationMs: Date.now() - thinkingStartedAt };
    }
    yield { kind: "llm_call", generationId: result?.generationId ?? null };
    if (!result) throw new ClaudeCliError("generic", "Genkit returned no model response");
    return result.message;
  };

  try {
    if (allowedFetchUrls.size > 0) {
      const messages: AnthropicLikeMessageParam[] = [{ role: "user", content: userContent }];
      let sawAnyText = false;
      for (let round = 0; round < 6; round++) {
        const response = yield* runStream(messages, [FETCH_URL_TOOL], () => {});
        const text = extractText(response);
        if (text) sawAnyText = true;
        const toolUses = response.content.filter(
          (block): block is Extract<AnthropicLikeMessage["content"][number], { type: "tool_use" }> => block.type === "tool_use"
        );
        if (toolUses.length === 0) {
          if (!sawAnyText) {
            throw new ClaudeCliError("generic", `Genkit returned empty text (stop_reason=${response.stop_reason ?? "unknown"})`);
          }
          return;
        }
        messages.push({ role: "assistant", content: response.content });
        const toolResults: AnthropicLikeContentBlock[] = [];
        for (const toolUse of toolUses) {
          const inputUrl = getToolInputUrl(toolUse.input);
          yield {
            kind: "tool_start",
            id: toolUse.id,
            name: toolUse.name,
            summary: zh ? "正在读取附件" : inputUrl ? `Fetching ${inputUrl}` : "Fetching attachment URL",
            input: toolUse.input,
          };
          const fetchResult =
            toolUse.name === "FetchUrl" && inputUrl
              ? await fetchAllowedUrl(inputUrl, allowedFetchUrls)
              : { isError: true, text: "FetchUrl failed: missing required url input." };
          yield {
            kind: "tool_end",
            id: toolUse.id,
            name: toolUse.name,
            isError: fetchResult.isError,
            resultText: zh ? (fetchResult.isError ? "未能读取附件" : "已读取附件") : fetchResult.text.slice(0, 2000),
          };
          toolResults.push({
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: fetchResult.text,
            is_error: fetchResult.isError,
          });
        }
        messages.push({ role: "user", content: toolResults });
      }
      throw new ClaudeCliError("generic", "Genkit exceeded FetchUrl tool round limit before producing a final answer.");
    }

    const maxAttempts = transport?.requestHeaders || genkitTransport.maxRetries ? 1 : GATEWAY_STREAM_MAX_ATTEMPTS;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let emittedOutput = false;
      let emittedText = false;
      try {
        const response = yield* runStream([{ role: "user", content: userContent }], undefined, (text) => {
          emittedOutput = true;
          emittedText ||= text;
        });
        if (!extractText(response) && !emittedText) {
          throw new ClaudeCliError("generic", `Genkit returned empty text (stop_reason=${response.stop_reason ?? "unknown"})`);
        }
        return;
      } catch (error) {
        const retryable = !emittedOutput && attempt < maxAttempts && isTransientGatewayStreamFailure(error);
        if (!retryable) throw error;
        log.warn(
          {
            attempt,
            maxAttempts,
            message: error instanceof Error ? error.message : String(error),
          },
          "gateway stream failed before first text; retrying once"
        );
        yield { kind: "boot", text: zh ? "正在重新连接模型…" : "Retrying model connection…" };
        await sleep(GATEWAY_STREAM_RETRY_DELAY_MS);
      }
    }
  } catch (err) {
    if (err instanceof ClaudeCliError && err.reason === "cancelled") throw err;
    const e = err as {
      message?: string;
      name?: string;
      status?: number;
      error?: { message?: string };
    };
    const message = e?.message || e?.error?.message || (err instanceof Error ? err.message : String(err));
    const details = gatewayFailureText(err);
    const reason = classifyFailure(details) ?? classifyFailure(message) ??
      (/\b403\b|forbidden|invalid[_ -]?token|api[_ -]?key/i.test(details) ? "auth" :
        /rate[_ -]?limit|quota|credits?|billing|balance|too many requests/i.test(details) ? "quota" : "generic");
    if (e?.name === "AbortError" && abort.signal.reason === TURN_CANCELLED_ABORT_REASON) {
      throw new ClaudeCliError("cancelled", "Studio turn cancelled");
    }
    if (e?.name === "AbortError") {
      throw new ClaudeCliError("generic", `Genkit timed out after ${Math.round(PER_REQUEST_TIMEOUT_MS / 1000)}s`);
    }
    throw new ClaudeCliError(reason, message);
  } finally {
    stopCancellationMonitor();
    clearTimeout(timer);
  }
}

export { fetchAllowedUrl } from "./claude/grounding";
