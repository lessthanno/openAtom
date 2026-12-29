import { transportVerdict } from "./confirmed-transport";
import type Anthropic from "@anthropic-ai/sdk";
import { generateStudioModelMessage } from "@atoms-demo/harness";
import type { Sandbox } from "e2b";
import { createRequire } from "node:module";
import type { AppRuntimeEnv, SseSend } from "./app-runtime";
import type { SessionRecord } from "./e2b-sessions";
import { resolveStudioAgentRuntimeKind, StudioAgentRuntimeError, type StudioAgentRuntime } from "./studio-agent-runtime";
import { buildStudioMissingMutationContinuePrompt, studioImplShouldContinueForMissingMutation } from "@/modules/app/studio-implementation-prompts";
import {
  type AgentModelOptions,
  type ClaudeAgentLoopResult,
  studioProgressMessage,
  StudioNoProgressGuard,
  resolveStudioMaxTurns,
  MAX_TOKENS_PER_TURN,
} from "./agent-loop/agent-settings";
import { shouldUseStudioPromptCache, createClaudeMessageWithRetry, isClaudeProviderUnavailableError } from "./agent-loop/message-transport";
import { ClaudeRequestCancelledError } from "./agent-loop/cancellation";
import { prepareMessages } from "./agent-loop/prepare-messages";
import { emitAssistantResponse, finishAgentRun } from "./agent-loop/run-output";
import { runTools } from "./agent-loop/run-tools";

const loadLocalCjsModule = createRequire(__filename);

// ─────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────

export interface ClaudeAgentLoopOptions extends AgentModelOptions {
  /**
   * Implementation turns must mutate workspace source. If the model ends
   * after only Read/Glob/Grep, inject a continuation instead of accepting
   * `end_turn`. Bounded; counts toward `maxTurns`.
   */
  requireSourceMutation?: boolean;
  /** Optional end-of-run check. The caller decides whether to start a repair. */
  postVerify?: (
    sandbox: Sandbox,
    session: SessionRecord
  ) => Promise<{
    ok: boolean;
    issues: string[];
  }>;
  /** Record the upstream generation id when the provider returns one. */
  onLlmCall?: (info: { generationId: string; agentKey: string }) => void;
  /**
   * Distributed cancellation probe supplied by the owning Studio turn. It is
   * intentionally callback-shaped so the runtime reads Redis instead of
   * relying on process-local state that breaks across service workers.
   */
  isCancellationRequested?: () => Promise<boolean>;
}

/**
 * Run an agent loop: send messages → Claude → handle tool_use against the
 * given sandbox → repeat until end_turn / budget / max_turns / error.
 */

export async function runClaudeAgentLoop(
  sandbox: Sandbox,
  session: SessionRecord,
  userMessage: string,
  env: AppRuntimeEnv,
  send: SseSend,
  opts: ClaudeAgentLoopOptions = {}
): Promise<ClaudeAgentLoopResult> {
  const runtime = resolveStudioAgentRuntimeKind();
  if (runtime === "legacy") {
    return runLegacyClaudeMessagesLoop(sandbox, session, userMessage, env, send, opts);
  }

  // The service emits CJS. Late-load the local adapter to avoid an eager
  // circular dependency; the adapter performs the native dynamic import of
  // the ESM-only Agent SDK package itself.
  const { claudeAgentSdkRuntime } = loadLocalCjsModule("./claude-agent-sdk-runtime") as { claudeAgentSdkRuntime: StudioAgentRuntime };
  return claudeAgentSdkRuntime.run({ sandbox, session, userMessage, env, send, options: opts });
}

/**
 * Temporary, explicit rollback implementation. Do not add new behavior here;
 * product/runtime work belongs in the official Agent SDK adapter.
 */

export async function runLegacyClaudeMessagesLoop(
  sandbox: Sandbox,
  session: SessionRecord,
  userMessage: string,
  env: AppRuntimeEnv,
  send: SseSend,
  opts: ClaudeAgentLoopOptions = {}
): Promise<ClaudeAgentLoopResult> {
  const { agentKey, displayName, log, model, totalBudgetMs, toolDefs, responseLanguage, systemPrompt, transport, messages } = prepareMessages(
    session,
    userMessage,
    env,
    send,
    opts
  );

  const startedAt = Date.now();
  let inputTokens = 0;
  let outputTokens = 0;
  let lastStopReason: Anthropic.Message["stop_reason"] | null = null;
  const generationIds: string[] = [];
  const noProgressGuard = new StudioNoProgressGuard();
  const isOpenRouter = shouldUseStudioPromptCache(transport);
  let wroteSource = false;
  let mutationContinuations = 0;

  const maxTurns = resolveStudioMaxTurns(opts.maxTurns);
  for (let turn = 0; turn < maxTurns; turn++) {
    if (opts.isCancellationRequested && (await opts.isCancellationRequested().catch(() => false))) {
      return {
        turns: turn,
        stopReason: "cancelled",
        inputTokens,
        outputTokens,
        elapsedMs: Date.now() - startedAt,
        totalUsd: 0,
        messages,
      };
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed > totalBudgetMs) {
      log(`turn ${turn} ⚠ budget exceeded`, { elapsedMs: elapsed, budgetMs: totalBudgetMs });
      send({
        error: `${agentKey}: budget of ${Math.round(totalBudgetMs / 1000)}s exceeded at turn ${turn}.`,
      });
      return {
        turns: turn,
        stopReason: "budget_exceeded",
        inputTokens,
        outputTokens,
        elapsedMs: elapsed,
        totalUsd: 0,
        messages,
      };
    }

    const turnStartedAt = Date.now();
    const lastMsg = messages[messages.length - 1];
    log(`turn ${turn} → request`, {
      messages: messages.length,
      lastRole: lastMsg?.role,
      contextTokensApprox: Math.round(JSON.stringify(messages).length / 4),
    });

    send({
      phase: "invoking-claude",
      message: studioProgressMessage(responseLanguage, turn === 0 ? "thinking" : "continuing"),
    });

    let resp: Anthropic.Message;
    try {
      const result = await createClaudeMessageWithRetry({
        generate: generateStudioModelMessage,
        transport,
        model,
        systemPrompt,
        messages,
        tools: toolDefs,
        turn,
        agentKey,
        displayName,
        turnStartedAt,
        log,
        send,
        responseLanguage,
        retryAttempts: transport.retryAttempts,
        defaultHeaders: transport.defaultHeaders,
        enablePromptCache: isOpenRouter,
        isCancellationRequested: opts.isCancellationRequested,
      });
      resp = result.message;
      if (opts.isCancellationRequested && (await opts.isCancellationRequested().catch(() => false))) {
        return {
          turns: turn,
          stopReason: "cancelled",
          inputTokens,
          outputTokens,
          elapsedMs: Date.now() - startedAt,
          totalUsd: 0,
          messages,
        };
      }
      if (isOpenRouter && result.generationId) {
        generationIds.push(result.generationId);
      }
    } catch (err) {
      if (err instanceof ClaudeRequestCancelledError) {
        return {
          turns: turn,
          stopReason: "cancelled",
          inputTokens,
          outputTokens,
          elapsedMs: Date.now() - startedAt,
          totalUsd: 0,
          messages,
        };
      }
      const e = err as { name?: string; message?: string; status?: number; code?: string };
      const turnElapsed = Date.now() - turnStartedAt;
      log(`turn ${turn} ✗ messages.create failed`, {
        name: e?.name,
        message: e?.message,
        status: e?.status,
        code: e?.code,
        elapsedMs: turnElapsed,
      });
      if (transportVerdict(e) !== "retry" || isClaudeProviderUnavailableError(e)) {
        throw new StudioAgentRuntimeError("MODEL_PROVIDER_UNAVAILABLE", "AI service is temporarily unavailable. Please retry.");
      }
      send({
        error: `${agentKey}: Claude SDK failed at turn ${turn} (${e?.status ?? "?"} ${e?.message ?? "unknown"})`,
        toolError: (e?.message ?? "").slice(0, 500),
      });
      return {
        turns: turn,
        stopReason: "error",
        inputTokens,
        outputTokens,
        elapsedMs: Date.now() - startedAt,
        totalUsd: 0,
        messages,
      };
    }

    inputTokens += resp.usage?.input_tokens ?? 0;
    outputTokens += resp.usage?.output_tokens ?? 0;
    lastStopReason = resp.stop_reason;
    const turnElapsed = Date.now() - turnStartedAt;
    log(`turn ${turn} ← response`, {
      stop_reason: resp.stop_reason,
      blocks: resp.content.length,
      blockTypes: resp.content.map((b) => b.type),
      input_tokens: resp.usage?.input_tokens,
      output_tokens: resp.usage?.output_tokens,
      elapsedMs: turnElapsed,
    });

    emitAssistantResponse(resp, send, log, turn);

    if (resp.stop_reason === "end_turn") {
      messages.push({ role: "assistant", content: resp.content });
      log(`turn ${turn} ✓ end_turn`);
      if (
        studioImplShouldContinueForMissingMutation({
          requireSourceMutation: opts.requireSourceMutation === true,
          wroteSource,
          continuationsUsed: mutationContinuations,
          remainingTurns: maxTurns - turn - 1,
        })
      ) {
        mutationContinuations += 1;
        log(`turn ${turn} ⚠ end_turn without source mutation — continuing`, { continuation: mutationContinuations });
        send({
          phase: "invoking-claude",
          message: studioProgressMessage(responseLanguage, "continuing"),
        });
        messages.push({
          role: "user",
          content: buildStudioMissingMutationContinuePrompt({ userRequest: userMessage }),
        });
        continue;
      }
      break;
    }
    if (resp.stop_reason === "max_tokens") {
      // Critical: when max_tokens fires mid-tool_use, the trailing tool_use
      // block has truncated input JSON. If we keep it, the next turn's API
      // call rejects with "assistant tool_use must be followed by tool_result"
      // (or worse, dispatches a tool with malformed args). Strip tool_use
      // blocks; keep text so context is preserved.
      // Keep only text blocks; strip the trailing partial tool_use.
      // Convert to MessageParam shape (content blocks, not full TextBlock with citations).
      const safeContent = resp.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => ({ type: "text" as const, text: b.text }));
      const stripped = resp.content.length - safeContent.length;
      const finalContent: Array<{ type: "text"; text: string }> = safeContent.length > 0 ? safeContent : [{ type: "text", text: "(continuing…)" }];
      messages.push({ role: "assistant", content: finalContent });
      log(`turn ${turn} ⚠ max_tokens — stripped ${stripped} partial tool_use, continuing`);
      // Surface this to the UI so the user understands why the next turn
      // takes ~similar time as the previous one (it's NOT stuck).
      send({
        phase: "invoking-claude",
        message: `${agentKey} turn ${turn}: response hit ${MAX_TOKENS_PER_TURN}-token limit, continuing in turn ${turn + 1}…`,
      });
      send({
        type: "agent_speak",
        agentKey,
        content: `(Output reached ${MAX_TOKENS_PER_TURN} token limit, continuing turn ${turn + 2}…)`,
      });
      messages.push({
        role: "user",
        content:
          `Your previous response was cut off by the ${MAX_TOKENS_PER_TURN}-token output limit.` +
          (stripped > 0 ? ` ${stripped} tool call(s) at the end of your response were incomplete and were NOT executed — you must retry them now.` : "") +
          " Do NOT skip any file writes or edits that were cut off; they did not happen. Resume your work and complete all remaining steps.",
      });
      continue;
    }
    // For tool_use and other stop reasons, keep full content (tool_use needed for tool_result pairing).
    messages.push({ role: "assistant", content: resp.content });
    if (resp.stop_reason !== "tool_use") {
      log(`turn ${turn} ⚠ unexpected stop_reason ${resp.stop_reason} — ending loop`);
      break;
    }

    const toolUses = resp.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    log(`turn ${turn} → dispatching ${toolUses.length} tool(s) in sandbox`, {
      tools: toolUses.map((t) => t.name),
    });

    const batch = await runTools({ sandbox, session, toolUses, send, log, noProgressGuard, opts });
    if (batch.cancelled) {
      return {
        turns: turn,
        stopReason: "cancelled",
        inputTokens,
        outputTokens,
        elapsedMs: Date.now() - batch.startedAt,
        totalUsd: 0,
        messages,
      };
    }
    wroteSource ||= batch.wroteSource;
    const { sandboxDead, toolResults, noProgressReason } = batch;

    messages.push({ role: "user", content: toolResults });

    if (sandboxDead) {
      // Bail immediately — every subsequent tool call would hit the same
      // SandboxNotFoundError and waste another Claude round-trip. The
      // caller (app.service.ts) checks `stopReason === "sandbox_dead"`
      // and runs the reopen-from-snapshot flow.
      log(`turn ${turn} ✗ sandbox is dead — aborting loop, caller should reopen`);
      send({
        toolError: "Sandbox disappeared mid-build (auto-reap / eviction). Reopening from the last snapshot…",
      });
      return {
        turns: turn,
        stopReason: "sandbox_dead",
        inputTokens,
        outputTokens,
        elapsedMs: Date.now() - startedAt,
        totalUsd: 0,
        messages,
      };
    }
    if (noProgressReason) {
      log(`turn ${turn} ✗ no progress`, { reason: noProgressReason });
      send({ toolError: noProgressReason });
      return {
        turns: turn + 1,
        stopReason: "no_progress",
        inputTokens,
        outputTokens,
        elapsedMs: Date.now() - startedAt,
        totalUsd: 0,
        messages,
      };
    }
  }

  return finishAgentRun({ sandbox, session, send, log, agentKey, opts, startedAt, lastStopReason, inputTokens, outputTokens, generationIds, messages });
}

export { type DistributedCancellationBinding, bindDistributedCancellationToAbortController, StudioSandboxToolCancelledError } from "./agent-loop/cancellation";
export { runCancellableStudioSandboxCommand, type ToolName, dispatchStudioSandboxTool, summarizeToolInput } from "./agent-loop/sandbox-tools";
export { appendBoundedToolOutput, sanitizeLiveToolOutput, resolveLiveToolOutputEmitIntervalMs, createLiveToolOutputEmitter } from "./agent-loop/live-output";
export {
  type ClaudeAgentLoopResult,
  type ClaudeAnthropicTransportConfig,
  type StudioResponseLanguage,
  type StudioProgressState,
  isInternalStudioReasoningNarration,
  resolveStudioResponseLanguage,
  boundedStudioPriorHistory,
  boundedStudioToolResult,
  StudioNoProgressGuard,
  resolveStudioMaxTurns,
  studioProgressMessage,
} from "./agent-loop/agent-settings";
export {
  studioPromptCacheRequestPatch,
  shouldUseStudioPromptCache,
  resolveClaudeAnthropicTransport,
  isClaudeProviderUnavailableError,
} from "./agent-loop/message-transport";
export { DEFAULT_SYSTEM_PROMPT } from "./agent-loop/coding-instructions";
