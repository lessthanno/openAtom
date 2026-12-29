import { resolveStudioResponseLanguage, type StudioResponseLanguage } from "@atoms-demo/harness/studio/response-language";
import type Anthropic from "@anthropic-ai/sdk";
import { Logger } from "@nestjs/common";
import { STUDIO_SANDBOX_LEASE_MS } from "@/modules/app/studio-sandbox-lifetime";
import { type ToolName } from "./sandbox-tools";

export interface AgentModelOptions {
  /** Persona / behavior. Defaults to a generic generated-app sandbox engineer. */
  systemPrompt?: string;
  /** Override which tools the model is allowed to call. Default: all. */
  toolNames?: ToolName[];
  /** Total time budget across all turns. Default 5 hours. */
  totalBudgetMs?: number;
  /** Per-run paid request ceiling. Callers use a smaller value for repairs. */
  maxTurns?: number;
  /** Override model. Defaults to env.ANTHROPIC_DEFAULT_SONNET_MODEL. */
  model?: string;
  /**
   * Identifier surfaced in logs + SSE (e.g. "engineer", "qa"). Lets the
   * frontend route per-persona events; lets server logs disambiguate
   * concurrent loops in the same session.
   */
  agentKey?: string;
  /**
   * Durable owner for the Agent SDK transcript. Studio passes its backend
   * turn id so a new user instruction never resumes a previous turn's model
   * conversation even when both turns share the same E2B runtime session.
   */
  transcriptScopeId?: string;
  /**
   * Discard the current scoped transcript before this query. Deterministic
   * repair attempts use the saved workspace plus an explicit repair brief;
   * replaying the transcript that produced the failed/no-op result can make
   * the model repeat that result instead of applying the requested change.
   */
  resetTranscriptBeforeRun?: boolean;
  /** Prior text messages, normalized and bounded before the model call. */
  priorHistory?: Array<{
    role: "user" | "assistant";
    content: string;
  }>;
  /**
   * Conversation language resolved from the user's raw instruction before a
   * caller wraps it in English implementation rules and diagnostics.
   */
  responseLanguage?: StudioResponseLanguage;
}

export const logger = new Logger("ClaudeSdkRunner");

// ─────────────────────────────────────────────────────────────────────────
// Tunables
// ─────────────────────────────────────────────────────────────────────────

/** Hard ceiling on agent loop iterations. Real builds finish in 5-15. */

const MAX_TURNS = 50;

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

// E2B caps sandbox lifetime / per-RPC timeout at 1h on the default plan.
// `Sandbox.create` returns `400: Timeout cannot be greater than 1 hours`
// for anything larger. Long-running builds extend mid-flight via
// `sandbox.setTimeout()` rather than asking for >1h up front.

export const E2B_MAX_TIMEOUT_MS = STUDIO_SANDBOX_LEASE_MS;

/**
 * Output token cap per turn. Sonnet 4.x supports up to 64k output, but most
 * single-page rewrites land in 12-20k. 16384 is a sweet spot: cuts the number
 * of `max_tokens → continue` round-trips in half vs the old 8192, while
 * staying well under provider limits across OpenRouter routes.
 */

export const MAX_TOKENS_PER_TURN = 16384;

/** Default total wall-clock budget for an entire agent run.
 *  Keep this aligned with the E2B sandbox lifetime for long builds. */

export const DEFAULT_TOTAL_BUDGET_MS = FIVE_HOURS_MS;

/** Maximum tool-result bytes fed back into the next paid model call. */

const TOOL_RESULT_CONTEXT_LIMIT = 20_000;

const PRIOR_HISTORY_MESSAGE_LIMIT = 12;

const PRIOR_HISTORY_CHARACTER_LIMIT = 12_000;

const REPEATED_READ_ONLY_TOOL_LIMIT = 3;

export interface ClaudeAgentLoopResult {
  turns: number;
  /** `sandbox_dead` = the E2B sandbox disappeared mid-loop (auto-reaped,
   *  killed by /close, concurrent-limit eviction, …). Caller should reopen
   *  from snapshot and optionally resume, not treat as a fatal "Claude
   *  failed" error. */
  stopReason: Anthropic.Message["stop_reason"] | "budget_exceeded" | "max_turns" | "no_progress" | "error" | "sandbox_dead" | "cancelled";
  inputTokens: number;
  outputTokens: number;
  elapsedMs: number;
  /** Actual USD cost from OpenRouter `/api/v1/generation` lookups. 0 when
   *  not using OpenRouter or when the cost endpoint is unreachable. */
  totalUsd: number;
  /** Final message list — useful if you want to persist it for resume. */
  messages: Anthropic.MessageParam[];
  /** Final answer produced by this exact SDK query. Resumed transcript frames
   * are deliberately excluded so callers cannot publish an older turn's text. */
  completionText?: string;
}

export interface ClaudeAnthropicTransportConfig {
  apiKey: string;
  baseURL: string;
  defaultHeaders: Record<string, string>;
  retryAttempts: number;
}

export { resolveStudioResponseLanguage, type StudioResponseLanguage };

export type StudioProgressState = "starting" | "thinking" | "continuing" | "waiting" | "retrying" | "network-retry";

const INTERNAL_STUDIO_REASONING_PREFIXES = [
  /^the user(?:'s)? (?:question|request|message|instruction) (?:is|asks|says|means)\b/i,
  /^the user is asking\b/i,
  /^(?:the )?task is to\b/i,
  /^(?:用户|使用者)(?:的)?(?:问题|请求|消息|指令)(?:是|为|意味着|要求)\s*[:：]?/u,
];

export function isInternalStudioReasoningNarration(input: string): boolean {
  const content = input.trim();
  return Boolean(content && INTERNAL_STUDIO_REASONING_PREFIXES.some((pattern) => pattern.test(content)));
}

export function boundedStudioPriorHistory(history: NonNullable<AgentModelOptions["priorHistory"]>): NonNullable<AgentModelOptions["priorHistory"]> {
  const selected: NonNullable<AgentModelOptions["priorHistory"]> = [];
  let remainingCharacters = PRIOR_HISTORY_CHARACTER_LIMIT;
  for (let index = history.length - 1; index >= 0 && selected.length < PRIOR_HISTORY_MESSAGE_LIMIT && remainingCharacters > 0; index -= 1) {
    const message = history[index];
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    const content = message.content.trim();
    if (!content) continue;
    const boundedContent = content.length <= remainingCharacters ? content : content.slice(-remainingCharacters);
    selected.unshift({ ...message, content: boundedContent });
    remainingCharacters -= boundedContent.length;
  }
  return selected;
}

export function boundedStudioToolResult(toolName: ToolName, result: string, limit = TOOL_RESULT_CONTEXT_LIMIT): string {
  if (result.length <= limit) return result;
  const marker = `\n...[${toolName} output truncated for model context]...\n`;
  if (toolName === "Bash" || toolName === "Grep" || toolName === "Glob") return marker + result.slice(-(limit - marker.length));
  const half = Math.floor((limit - marker.length) / 2);
  return result.slice(0, half) + marker + result.slice(-half);
}

export class StudioNoProgressGuard {
  private lastFingerprint = "";
  private repeated = 0;

  observe(toolName: ToolName, input: unknown, result: string, failed: boolean): string | null {
    if ((toolName === "Write" || toolName === "Edit") && !failed) {
      this.lastFingerprint = "";
      this.repeated = 0;
      return null;
    }
    const fingerprint = `${toolName}:${JSON.stringify(input ?? {})}:${result}`;
    if (fingerprint === this.lastFingerprint) this.repeated += 1;
    else {
      this.lastFingerprint = fingerprint;
      this.repeated = 1;
    }
    return this.repeated >= REPEATED_READ_ONLY_TOOL_LIMIT
      ? `Repeated ${toolName} produced the same result ${this.repeated} times without a file mutation.`
      : null;
  }
}

export function resolveStudioMaxTurns(requested: number | undefined, ceiling = MAX_TURNS): number {
  return Math.max(1, Math.min(ceiling, Math.trunc(requested ?? ceiling)));
}

export function studioProgressMessage(
  language: StudioResponseLanguage,
  state: StudioProgressState,
  _details: { elapsedSeconds?: number; attempt?: number; maxAttempts?: number; retryDelaySeconds?: number } = {}
): string {
  const working = state === "continuing";
  if (language === "Chinese") return working ? "正在处理…" : "正在思考…";
  return working ? "Working…" : "Thinking…";
}
