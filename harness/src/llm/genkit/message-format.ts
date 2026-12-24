import { randomUUID } from "node:crypto";

export interface AnthropicLikeTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export type AnthropicLikeContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: unknown; is_error?: boolean }
  | {
      type: "image";
      source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string };
    };

export interface AnthropicLikeMessageParam {
  role: "user" | "assistant";
  content: string | AnthropicLikeContentBlock[];
}

export interface AnthropicLikeMessage {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: Array<Extract<AnthropicLikeContentBlock, { type: "text" | "thinking" | "tool_use" }>>;
  stop_reason: "end_turn" | "max_tokens" | "stop_sequence" | "tool_use" | null;
  stop_sequence: null;
  usage: { input_tokens: number; output_tokens: number };
}

function stringifyToolContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (item && typeof item === "object" && "text" in item && typeof item.text === "string" ? item.text : JSON.stringify(item)))
      .join("\n");
  }
  return content == null ? "" : JSON.stringify(content);
}

function asBlocks(content: AnthropicLikeMessageParam["content"]): AnthropicLikeContentBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return content;
}

export function toGenkitMessages(messages: AnthropicLikeMessageParam[]): Array<{
  role: "user" | "model" | "tool";
  content: Array<Record<string, unknown>>;
}> {
  const toolNames = new Map<string, string>();
  const converted: Array<{ role: "user" | "model" | "tool"; content: Array<Record<string, unknown>> }> = [];

  for (const message of messages) {
    const blocks = asBlocks(message.content);
    if (message.role === "assistant") {
      const content: Array<Record<string, unknown>> = [];
      for (const block of blocks) {
        if (block.type === "text" && block.text) content.push({ text: block.text });
        if (block.type === "thinking" && block.thinking) content.push({ reasoning: block.thinking });
        if (block.type === "tool_use") {
          toolNames.set(block.id, block.name);
          content.push({
            toolRequest: {
              name: block.name,
              ref: block.id,
              input: block.input ?? {},
            },
          });
        }
      }
      if (content.length > 0) converted.push({ role: "model", content });
      continue;
    }

    const userParts: Array<Record<string, unknown>> = [];
    const toolParts: Array<Record<string, unknown>> = [];
    for (const block of blocks) {
      if (block.type === "text" && block.text) userParts.push({ text: block.text });
      if (block.type === "image") {
        if (block.source.type === "base64") {
          userParts.push({
            media: {
              url: `data:${block.source.media_type};base64,${block.source.data}`,
              contentType: block.source.media_type,
            },
          });
        } else {
          userParts.push({ media: { url: block.source.url } });
        }
      }
      if (block.type === "tool_result") {
        toolParts.push({
          toolResponse: {
            name: toolNames.get(block.tool_use_id) ?? "tool",
            ref: block.tool_use_id,
            output: stringifyToolContent(block.content),
          },
        });
      }
    }
    if (userParts.length > 0) converted.push({ role: "user", content: userParts });
    if (toolParts.length > 0) converted.push({ role: "tool", content: toolParts });
  }

  return converted;
}

function toAnthropicStopReason(finishReason: string | undefined, hasTools: boolean): AnthropicLikeMessage["stop_reason"] {
  if (hasTools) return "tool_use";
  if (finishReason === "length") return "max_tokens";
  if (finishReason === "stop" || finishReason === "unknown" || finishReason === "other") return "end_turn";
  return "end_turn";
}

export function toAnthropicMessage(
  model: string,
  response: {
    text?: string | undefined;
    finishReason?: string | undefined;
    usage?: { inputTokens?: number | undefined; outputTokens?: number | undefined } | undefined;
    toolRequests?: Array<{ toolRequest?: { name?: string | undefined; ref?: string | undefined; input?: unknown } | undefined }> | undefined;
    message?:
      | {
          content?:
            | Array<{
                text?: string | undefined;
                reasoning?: string | undefined;
                toolRequest?: { name?: string | undefined; ref?: string | undefined; input?: unknown } | undefined;
              }>
            | undefined;
        }
      | undefined;
  }
): AnthropicLikeMessage {
  const content: AnthropicLikeMessage["content"] = [];
  for (const part of response.message?.content ?? []) {
    if (part.reasoning) content.push({ type: "thinking", thinking: part.reasoning });
    if (part.text) content.push({ type: "text", text: part.text });
    if (part.toolRequest?.name) {
      content.push({
        type: "tool_use",
        id: part.toolRequest.ref || `tool_${randomUUID()}`,
        name: part.toolRequest.name,
        input: part.toolRequest.input ?? {},
      });
    }
  }
  if (content.length === 0 && response.text) {
    content.push({ type: "text", text: response.text });
  }
  for (const request of response.toolRequests ?? []) {
    const tool = request.toolRequest;
    if (!tool?.name) continue;
    const id = tool.ref || `tool_${randomUUID()}`;
    if (content.some((block) => block.type === "tool_use" && block.id === id)) continue;
    content.push({ type: "tool_use", id, name: tool.name, input: tool.input ?? {} });
  }

  return {
    id: `genkit_${randomUUID()}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: toAnthropicStopReason(
      response.finishReason,
      content.some((block) => block.type === "tool_use")
    ),
    stop_sequence: null,
    usage: {
      input_tokens: response.usage?.inputTokens ?? 0,
      output_tokens: response.usage?.outputTokens ?? 0,
    },
  };
}
