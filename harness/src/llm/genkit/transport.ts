import { AsyncLocalStorage } from "node:async_hooks";
import { openAICompatible } from "@genkit-ai/compat-oai";
import { genkit, type Genkit } from "genkit";

const OPENROUTER_PLUGIN = "openrouter";

const DEFAULT_ANTHROPIC_BASE_URL = "https://openrouter.ai/api";

export interface GenkitTransport {
  apiKey: string;
  baseURL?: string | undefined;
  defaultHeaders?: Record<string, string> | undefined;
  requestHeaders?: Record<string, string> | undefined;
  maxRetries?: number | undefined;
}

export interface GenerationCapture {
  generationId: string | null;
  status?: number;
  networkCode?: string;
}

export const generationCapture = new AsyncLocalStorage<GenerationCapture>();

const genkitCache = new Map<string, Genkit>();

export function resolveOpenAiCompatibleBaseUrl(baseURL?: string): string {
  const raw = (baseURL?.trim() || process.env.OPENROUTER_BASE_URL || process.env.ANTHROPIC_BASE_URL || DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, "");
  try {
    const parsed = new URL(raw);
    if (parsed.hostname === "openrouter.ai") {
      if (parsed.pathname === "/api" || parsed.pathname === "/api/") {
        parsed.pathname = "/api/v1";
        return parsed.toString().replace(/\/+$/, "");
      }
      if (!parsed.pathname.endsWith("/v1")) {
        parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/v1`;
        return parsed.toString().replace(/\/+$/, "");
      }
    }
  } catch {
    // Fall through to the raw value for non-URL custom transports.
  }
  if (raw.endsWith("/api")) return `${raw}/v1`;
  return raw;
}

export function getOpenRouterGenerationId(headers: Headers): string | null {
  return headers.get("x-generation-id") ?? headers.get("x-openrouter-generation-id");
}

function cacheKey(transport: GenkitTransport, baseURL: string): string {
  return JSON.stringify({
    apiKeyLen: transport.apiKey.length,
    apiKeyTail: transport.apiKey.slice(-6),
    baseURL,
    defaultHeaders: transport.defaultHeaders ?? {},
    requestHeaders: transport.requestHeaders ?? {},
    maxRetries: transport.maxRetries ?? 0,
  });
}

export function getGenkit(transport: GenkitTransport): { ai: Genkit; baseURL: string } {
  const baseURL = resolveOpenAiCompatibleBaseUrl(transport.baseURL);
  const key = cacheKey(transport, baseURL);
  const cached = genkitCache.get(key);
  if (cached) return { ai: cached, baseURL };

  const headers = {
    ...(transport.defaultHeaders ?? {}),
    ...(transport.requestHeaders ?? {}),
  };
  const ai = genkit({
    plugins: [
      openAICompatible({
        name: OPENROUTER_PLUGIN,
        apiKey: transport.apiKey,
        baseURL,
        maxRetries: transport.maxRetries ?? 0,
        defaultHeaders: Object.keys(headers).length > 0 ? headers : undefined,
        fetch: (async (input: unknown, init?: unknown) => {
          // The compat SDK hides the underlying socket code and retries 429 by
          // default. Let Studio decide once per call, never once per SDK layer.
          const capture = generationCapture.getStore();
          let response: Response;
          try {
            response = await fetch(input as string | URL | Request, init as RequestInit | undefined);
          } catch (error) {
            const { code } = (error as { cause?: { code?: unknown } })?.cause ?? {};
            if (capture && typeof code === "string" && /^(ECONNRESET|EPIPE|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/.test(code)) {
              capture.networkCode = code;
            }
            throw error;
          }
          if (capture) {
            capture.status = response.status;
            capture.generationId = getOpenRouterGenerationId(response.headers) ?? capture.generationId;
          }
          return response;
        }) as never,
      }),
    ],
  });
  genkitCache.set(key, ai);
  return { ai, baseURL };
}

export function modelName(model: string): string {
  return model.startsWith(`${OPENROUTER_PLUGIN}/`) ? model : `${OPENROUTER_PLUGIN}/${model}`;
}

export function resolveGenkitApiKey(explicit?: string): string {
  return explicit || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY || "";
}
