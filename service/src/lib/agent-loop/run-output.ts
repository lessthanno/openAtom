import type Anthropic from "@anthropic-ai/sdk";
import type { Sandbox } from "e2b";
import type { SseSend } from "../app-runtime";
import type { SessionRecord } from "../e2b-sessions";
import type { ClaudeAgentLoopOptions } from "../claude-sdk-runner";
import { summarizeToolInput } from "./sandbox-tools";
import { isInternalStudioReasoningNarration, type ClaudeAgentLoopResult } from "./agent-settings";
type Log = (message: string, extra?: Record<string, unknown>) => void;
export function emitAssistantResponse(resp: Anthropic.Message, send: SseSend, log: Log, turn: number) {
  // Forward user-facing text + tool_use to UI. Keep the full response in
  // `messages` for model continuity, but never persist obvious private
  // request-analysis prose into the replayable SSE timeline.
  const hasToolUse = resp.content.some((block) => block.type === "tool_use");
  for (const block of resp.content) {
    if (block.type === "text" && block.text) {
      if (!hasToolUse || !isInternalStudioReasoningNarration(block.text)) {
        send({ content: block.text });
      } else {
        log("suppressed internal reasoning narration from Studio SSE", { turn, bytes: Buffer.byteLength(block.text, "utf8") });
      }
    } else if (block.type === "tool_use") {
      send({
        type: "tool_use",
        toolUse: {
          id: block.id,
          name: block.name,
          summary: summarizeToolInput(block.name, block.input),
        },
      });
      if ((block.name === "Write" || block.name === "Edit") && typeof (block.input as Record<string, unknown>)?.file_path === "string") {
        send({
          fileEdit: { path: (block.input as Record<string, string>).file_path },
        });
      }
    }
  }
}

type LoopSummary = {
  sandbox: Sandbox;
  session: SessionRecord;
  send: SseSend;
  log: Log;
  agentKey: string;
  opts: ClaudeAgentLoopOptions;
  startedAt: number;
  lastStopReason: Anthropic.Message["stop_reason"] | null;
  inputTokens: number;
  outputTokens: number;
  generationIds: string[];
  messages: Anthropic.MessageParam[];
};
export async function finishAgentRun({
  sandbox,
  session,
  send,
  log,
  agentKey,
  opts,
  startedAt,
  lastStopReason,
  inputTokens,
  outputTokens,
  generationIds,
  messages,
}: LoopSummary): Promise<ClaudeAgentLoopResult> {
  // Optional post-verify: if the model declared end_turn but our checks
  // disagree, surface as a warning. We don't auto-retry here — caller can
  // either re-prompt the user or kick off another loop with the issues
  // baked into the prompt.
  if (lastStopReason === "end_turn" && opts.postVerify) {
    log("post-verify: running self-check");
    try {
      const v = await opts.postVerify(sandbox, session);
      if (!v.ok && v.issues.length > 0) {
        log("post-verify ✗", { issues: v.issues });
        send({
          type: "agent_speak",
          agentKey,
          content: "⚠ Self-check found issues:\n" + v.issues.map((i) => "- " + i).join("\n"),
        });
      } else {
        log("post-verify ✓");
      }
    } catch (e) {
      log("post-verify error", { err: e instanceof Error ? e.message : String(e) });
    }
  }

  const totalMs = Date.now() - startedAt;

  // NOTE: cost lookup moved out of this loop. Each generation_id is
  // recorded synchronously via `opts.onLlmCall` and the
  // `charge-reconcile` BullMQ worker drains pending rows in the
  // background. We keep `totalUsd: 0` in the return shape for backward
  // compat with callers; they should not rely on it for billing
  // anymore.
  log("loop done", {
    turns: messages.filter((m) => m.role === "assistant").length,
    stop_reason: lastStopReason,
    inputTokens,
    outputTokens,
    generationsRecorded: generationIds.length,
    totalMs,
  });
  send({
    phase: "invoking-claude",
    message: `${agentKey} done. Turns=${messages.filter((m) => m.role === "assistant").length}, in=${inputTokens}t, out=${outputTokens}t, gen=${generationIds.length}, ${Math.round(totalMs / 1000)}s.`,
  });

  return {
    turns: messages.filter((m) => m.role === "assistant").length,
    stopReason: lastStopReason === "tool_use" ? "max_turns" : (lastStopReason ?? "max_turns"),
    inputTokens,
    outputTokens,
    elapsedMs: totalMs,
    // Vestigial — see "loop done" comment above. Cost is now resolved
    // by the reconcile worker against `llm_charges` rows.
    totalUsd: 0,
    messages,
  };
}
