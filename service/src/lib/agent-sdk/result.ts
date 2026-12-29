import { ConfirmedTransportInterruption, transportVerdict } from "../confirmed-transport";
import type Anthropic from "@anthropic-ai/sdk";
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { isClaudeProviderUnavailableError, isInternalStudioReasoningNarration, type ClaudeAgentLoopResult } from "../claude-sdk-runner";
import { StudioAgentRuntimeError } from "../studio-agent-runtime";

export class StreamingTextGate {
  private readonly blocks = new Map<number, { buffer: string; decided: boolean; suppress: boolean }>();

  push(index: number, delta: string, emit: (text: string) => void): void {
    const state = this.blocks.get(index) ?? { buffer: "", decided: false, suppress: false };
    if (state.decided) {
      if (!state.suppress) emit(delta);
      return;
    }
    state.buffer += delta;
    if (state.buffer.length >= 120 || /[\n。.!?]\s/u.test(state.buffer)) {
      state.decided = true;
      state.suppress = isInternalStudioReasoningNarration(state.buffer);
      if (!state.suppress) emit(state.buffer);
      state.buffer = "";
    }
    this.blocks.set(index, state);
  }

  finish(emit: (text: string) => void): void {
    for (const state of this.blocks.values()) {
      if (!state.decided && state.buffer && !isInternalStudioReasoningNarration(state.buffer)) emit(state.buffer);
    }
    this.blocks.clear();
  }
}

export function tokens(result: SDKResultMessage): { inputTokens: number; outputTokens: number } {
  return Object.values(result.modelUsage).reduce(
    (sum, usage) => ({ inputTokens: sum.inputTokens + usage.inputTokens, outputTokens: sum.outputTokens + usage.outputTokens }),
    { inputTokens: 0, outputTokens: 0 }
  );
}

export function resultStopReason(result: SDKResultMessage): ClaudeAgentLoopResult["stopReason"] {
  if (result.subtype === "success") return "end_turn";
  if (result.subtype === "error_max_turns") return "max_turns";
  if (result.subtype === "error_max_budget_usd") return "budget_exceeded";
  return "error";
}

export function throwStableSdkFailure(message: string, unknownAsRuntimeInterruption = false, error?: unknown): void {
  const verdict = transportVerdict({ message, cause: error });
  if (unknownAsRuntimeInterruption && verdict === "retry") throw new ConfirmedTransportInterruption(isClaudeProviderUnavailableError(message));
  if (verdict === "stop" && unknownAsRuntimeInterruption) {
    throw new StudioAgentRuntimeError("MODEL_PROVIDER_UNAVAILABLE", "AI service is temporarily unavailable. Please retry.");
  }
  if (isClaudeProviderUnavailableError(message)) {
    throw new StudioAgentRuntimeError("MODEL_PROVIDER_UNAVAILABLE", "AI service is temporarily unavailable. Please retry.");
  }
  if (unknownAsRuntimeInterruption) {
    throw new StudioAgentRuntimeError("MODEL_RUNTIME_INTERRUPTED", "The coding runtime ended before the task finished. Please retry.");
  }
}

export function assistantTranscriptText(messages: Anthropic.MessageParam[]): string {
  return messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) =>
      typeof message.content === "string"
        ? [message.content]
        : message.content.flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    )
    .join("\n");
}
