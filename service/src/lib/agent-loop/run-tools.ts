import type Anthropic from "@anthropic-ai/sdk";
import type { Sandbox } from "e2b";
import type { SseSend } from "../app-runtime";
import type { SessionRecord } from "../e2b-sessions";
import { isStudioImplMutationToolName } from "@/modules/app/studio-implementation-prompts";
import { type ToolName, dispatchStudioSandboxTool } from "./sandbox-tools";
import { StudioNoProgressGuard, boundedStudioToolResult } from "./agent-settings";
import { StudioSandboxToolCancelledError } from "./cancellation";
import { createLiveToolOutputEmitter, TOOL_RESULT_SSE_TRUNCATE } from "./live-output";
import { type ClaudeAgentLoopOptions } from "../claude-sdk-runner";

export async function runTools({
  sandbox,
  session,
  toolUses,
  send,
  log,
  noProgressGuard,
  opts,
}: {
  sandbox: Sandbox;
  session: SessionRecord;
  toolUses: Anthropic.ToolUseBlock[];
  send: SseSend;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  noProgressGuard: StudioNoProgressGuard;
  opts: ClaudeAgentLoopOptions;
}) {
  let wroteSource = false;
  let sandboxDead = false;
  let noProgressReason: string | null = null;
  const toolResults: Anthropic.ToolResultBlockParam[] = [];
  for (const block of toolUses) {
    const startedAt = Date.now();
    const liveOutput = createLiveToolOutputEmitter(send, block.id, block.name);
    let isError = false;
    let resultText: string;
    try {
      resultText = await dispatchStudioSandboxTool(sandbox, session, block.name, block.input, liveOutput.push, opts.isCancellationRequested);
      const ms = Date.now() - startedAt;
      log(`  tool ${block.name} ✓`, {
        id: block.id,
        ms,
        outBytes: resultText.length,
        sample: resultText.slice(0, 80),
      });
    } catch (err) {
      if (err instanceof StudioSandboxToolCancelledError) {
        return { cancelled: true as const, startedAt };
      }
      isError = true;
      const ms = Date.now() - startedAt;
      const msg = err instanceof Error ? err.message : String(err);
      resultText = `Error: ${msg}`;
      log(`  tool ${block.name} ✗`, { id: block.id, ms, err: msg });
      // Detect "sandbox is gone" so the outer loop can bail instead of
      // burning Claude calls on a dead sandbox. Matches E2B's error
      // texts: `SandboxNotFoundError`, `sandbox was not found`,
      // `sandbox is probably not running`, and the hint "likely due to
      // sandbox timeout" (all observed in the wild).
      if (/sandboxnotfounderror|sandbox was not found|sandbox is probably not running|sandbox timeout/i.test(msg)) {
        sandboxDead = true;
      }
    } finally {
      liveOutput.flush();
    }
    send({
      type: "tool_result",
      toolResult: {
        toolUseId: block.id,
        name: block.name,
        isError,
        content: resultText.slice(0, TOOL_RESULT_SSE_TRUNCATE),
      },
    });
    if (isError) send({ toolError: resultText.slice(0, 500) });
    if (!isError && isStudioImplMutationToolName(block.name)) wroteSource = true;
    noProgressReason ??= noProgressGuard.observe(block.name as ToolName, block.input, resultText, isError);
    toolResults.push({
      type: "tool_result" as const,
      tool_use_id: block.id,
      content: boundedStudioToolResult(block.name as ToolName, resultText),
      ...(isError ? { is_error: true } : {}),
    });
  }
  return { cancelled: false as const, wroteSource, sandboxDead, toolResults, noProgressReason };
}
