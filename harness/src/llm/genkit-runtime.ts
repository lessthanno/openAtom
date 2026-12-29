import { randomUUID } from "node:crypto";
import { type Genkit } from "genkit";
import { type GenkitTransport, modelName, getGenkit, type GenerationCapture, generationCapture } from "./genkit/transport";
import {
  type AnthropicLikeMessageParam,
  type AnthropicLikeTool,
  type AnthropicLikeMessage,
  toGenkitMessages,
  toAnthropicMessage,
} from "./genkit/message-format";

export interface GenerateStudioModelRequest {
  transport: GenkitTransport;
  model: string;
  system?: string | undefined;
  messages: AnthropicLikeMessageParam[];
  tools?: AnthropicLikeTool[] | undefined;
  maxTokens: number;
  signal?: AbortSignal | undefined;
}

export interface GenerateStudioModelResult {
  message: AnthropicLikeMessage;
  generationId: string | null;
}

export type StudioModelStreamEvent =
  { kind: "thinking"; text: string } | { kind: "token"; text: string } | { kind: "tool_request"; id: string; name: string; input: unknown };

function defineRequestTools(ai: Genkit, tools: AnthropicLikeTool[] | undefined) {
  return (tools ?? []).map((tool) =>
    ai.dynamicTool(
      {
        name: tool.name,
        description: tool.description ?? tool.name,
        inputJsonSchema: tool.input_schema,
      },
      async () => ""
    )
  );
}

function buildGenerateOptions(request: GenerateStudioModelRequest, ai: Genkit) {
  const tools = defineRequestTools(ai, request.tools);
  return {
    model: modelName(request.model),
    system: request.system,
    messages: toGenkitMessages(request.messages),
    tools: tools.length > 0 ? tools : undefined,
    returnToolRequests: tools.length > 0,
    abortSignal: request.signal,
    config: {
      maxOutputTokens: request.maxTokens,
    },
  };
}

// Preserve the original error chain and only the transport metadata needed
// for retry decisions. Never include the raw request, headers or generation ID.
function transportError(error: unknown, capture: GenerationCapture) {
  if (!capture.networkCode && !capture.generationId && !(capture.status && capture.status >= 400)) return error;
  if (!(error instanceof Error) || error.name === "AbortError") return error;
  return Object.assign(new Error(error.message, { cause: error }), {
    name: error.name,
    ...(capture.networkCode ? { code: capture.networkCode } : {}),
    ...(capture.status && capture.status >= 400 ? { status: capture.status } : {}),
    ...(capture.generationId ? { generationStarted: true } : {}),
  });
}

export async function generateStudioModelMessage(request: GenerateStudioModelRequest): Promise<GenerateStudioModelResult> {
  const { ai } = getGenkit(request.transport);
  const capture: GenerationCapture = { generationId: null };
  const response = await generationCapture.run(capture, () => ai.generate(buildGenerateOptions(request, ai) as never))
    .catch((error: unknown) => { throw transportError(error, capture); });
  if (request.signal?.aborted) {
    const error = new Error("Studio turn cancelled");
    error.name = "AbortError";
    throw error;
  }
  if (response.finishReason === "aborted") {
    const error = new Error("Studio turn cancelled");
    error.name = "AbortError";
    throw error;
  }
  return {
    message: toAnthropicMessage(request.model, response),
    generationId: capture.generationId,
  };
}

function chunkEvents(chunk: { text?: string; content?: Array<Record<string, unknown>>; reasoning?: string }): StudioModelStreamEvent[] {
  const events: StudioModelStreamEvent[] = [];
  if (chunk.reasoning) events.push({ kind: "thinking", text: chunk.reasoning });
  if (chunk.text) events.push({ kind: "token", text: chunk.text });
  for (const part of chunk.content ?? []) {
    const toolRequest = part.toolRequest as { name?: string; ref?: string; input?: unknown } | undefined;
    if (toolRequest?.name) {
      events.push({
        kind: "tool_request",
        id: toolRequest.ref || `tool_${randomUUID()}`,
        name: toolRequest.name,
        input: toolRequest.input ?? {},
      });
    }
    if (typeof part.reasoning === "string" && part.reasoning && part.reasoning !== chunk.reasoning) {
      events.push({ kind: "thinking", text: part.reasoning });
    }
  }
  return events;
}

export async function* streamStudioModelMessage(request: GenerateStudioModelRequest): AsyncGenerator<StudioModelStreamEvent, GenerateStudioModelResult> {
  const { ai } = getGenkit(request.transport);
  const capture: GenerationCapture = { generationId: null };
  const pending: StudioModelStreamEvent[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  let failure: unknown;
  let finalResponse: Parameters<typeof toAnthropicMessage>[1] | undefined;

  const work = generationCapture.run(capture, async () => {
    try {
      const { stream, response } = ai.generateStream(buildGenerateOptions(request, ai) as never);
      for await (const chunk of stream) {
        pending.push(...chunkEvents(chunk as { text?: string; content?: Array<Record<string, unknown>>; reasoning?: string }));
        wake?.();
      }
      finalResponse = await response;
    } catch (error) {
      failure = transportError(error, capture);
    } finally {
      finished = true;
      wake?.();
    }
  });

  while (!finished || pending.length > 0) {
    if (pending.length > 0) {
      yield pending.shift()!;
      continue;
    }
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  await work;

  if (failure) throw failure;
  if (!finalResponse) throw new Error("Genkit stream ended without a response");
  if (request.signal?.aborted || finalResponse.finishReason === "aborted") {
    const error = new Error("Studio turn cancelled");
    error.name = "AbortError";
    throw error;
  }

  return {
    message: toAnthropicMessage(request.model, finalResponse),
    generationId: capture.generationId,
  };
}

export type { GenkitTransport } from "./genkit/transport";
export type { AnthropicLikeTool } from "./genkit/message-format";
export type { AnthropicLikeContentBlock } from "./genkit/message-format";
export type { AnthropicLikeMessageParam } from "./genkit/message-format";
export type { AnthropicLikeMessage } from "./genkit/message-format";
export { resolveOpenAiCompatibleBaseUrl } from "./genkit/transport";
export { getOpenRouterGenerationId } from "./genkit/transport";
export { resolveGenkitApiKey } from "./genkit/transport";
