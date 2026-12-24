import type Anthropic from "@anthropic-ai/sdk";
import type { AppRuntimeEnv, SseSend } from "../app-runtime";
import type { SessionRecord } from "../e2b-sessions";
import { pickTools } from "./sandbox-tools";
import {
  type AgentModelOptions,
  logger,
  DEFAULT_TOTAL_BUDGET_MS,
  resolveStudioResponseLanguage,
  studioProgressMessage,
  boundedStudioPriorHistory,
} from "./agent-settings";
import { DEFAULT_SYSTEM_PROMPT } from "./coding-instructions";
import { resolveClaudeAnthropicTransport } from "./message-transport";

export function prepareMessages(session: SessionRecord, userMessage: string, env: AppRuntimeEnv, send: SseSend, opts: AgentModelOptions) {
  const agentKey = opts.agentKey ?? "engineer";
  // User-facing display name for phase messages. Engineering identifiers
  // (impl/eng/qa) leak the internal pipeline; the chat UI shows these
  // strings to end users so map to plain English roles.
  const displayName =
    agentKey === "impl"
      ? "Coder"
      : agentKey === "eng" || agentKey === "engineer"
        ? "Engineer"
        : agentKey === "planner"
          ? "Planner"
          : agentKey === "qa"
            ? "QA"
            : agentKey.charAt(0).toUpperCase() + agentKey.slice(1);
  const tag = `[claude-sdk session=${session.sessionId} agent=${agentKey}]`;
  const log = (msg: string, extra?: Record<string, unknown>) => {
    if (extra) {
      logger.debug(`${tag} ${msg} ${JSON.stringify(extra)}`);
    } else {
      logger.debug(`${tag} ${msg}`);
    }
  };

  const model = opts.model ?? env.ANTHROPIC_DEFAULT_SONNET_MODEL;
  const totalBudgetMs = opts.totalBudgetMs ?? DEFAULT_TOTAL_BUDGET_MS;
  const toolDefs = pickTools(opts.toolNames);
  const responseLanguage = opts.responseLanguage ?? resolveStudioResponseLanguage(userMessage, opts.priorHistory);
  const communicationGuidance = `CONVERSATION LANGUAGE
- Write all user-facing narration, progress explanations, and the final summary in English.
- Keep code identifiers and tool names unchanged. This rule controls the Studio conversation only; it does not override the generated app UI language requirements below.

PRIVATE REASONING BOUNDARY
- Never expose chain-of-thought, hidden analysis, decision rationale, or a restatement beginning with phrases such as "The user's question is", "The user is asking", or "The fix is".
- Before a tool call, user-visible narration may only be a brief action update (at most two sentences) describing what you are checking or changing.
- Put conclusions and verified results in the final response; do not narrate speculative reasoning.`;
  const systemPrompt = `${opts.systemPrompt ?? DEFAULT_SYSTEM_PROMPT}\n\n${communicationGuidance}`;
  const transport = resolveClaudeAnthropicTransport(env);

  log("loop start", {
    model,
    baseURL: transport.baseURL,
    workDir: session.workDir,
    tools: toolDefs.map((t) => t.name),
    budgetMs: totalBudgetMs,
    promptBytes: Buffer.byteLength(userMessage, "utf8"),
  });

  send({
    phase: "invoking-claude",
    message: studioProgressMessage(responseLanguage, "starting"),
  });

  // Convert prior chat history (raw shape) → Anthropic.MessageParam[].
  // Empty-content entries are
  // skipped (Anthropic rejects empty blocks).
  const rawHistory: Anthropic.MessageParam[] = boundedStudioPriorHistory(opts.priorHistory ?? [])
    .filter((m) => typeof m.content === "string" && m.content.trim().length > 0)
    .map((m) => ({
      role: m.role,
      content: m.content,
    }));

  // Anthropic requires the first message to be `role: "user"`. Drop any
  // leading assistant entries (front-end may stitch a system-style preamble
  // there during streaming).
  while (rawHistory.length > 0 && rawHistory[0]!.role !== "user") {
    rawHistory.shift();
  }

  // Anthropic also rejects two consecutive same-role messages. Merge them
  // by joining content. Multi-agent flows (planner → engineer → coder) emit
  // multiple assistant bubbles in a row; that's a UI concern, not the API's.
  const historyMessages: Anthropic.MessageParam[] = [];
  for (const m of rawHistory) {
    const prev = historyMessages[historyMessages.length - 1];
    if (prev && prev.role === m.role) {
      const prevBlocks: Anthropic.ContentBlockParam[] = typeof prev.content === "string" ? [{ type: "text", text: prev.content }] : prev.content;
      const curBlocks: Anthropic.ContentBlockParam[] = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
      // Inline the "\n\n" separator into the trailing text block of prev
      // (or leading text block of cur). A standalone block of "\n\n"
      // is whitespace-only — Anthropic rejects it as an empty text block.
      const merged: Anthropic.ContentBlockParam[] = [...prevBlocks];
      const tail = merged[merged.length - 1];
      if (tail && tail.type === "text") {
        merged[merged.length - 1] = { ...tail, text: tail.text + "\n\n" };
        merged.push(...curBlocks);
      } else {
        // prev ended with non-text (image); fold separator into first text of cur
        const head = curBlocks[0];
        if (head && head.type === "text") {
          merged.push({ ...head, text: "\n\n" + head.text }, ...curBlocks.slice(1));
        } else {
          // Both adjacent blocks are non-text — separator can be skipped.
          merged.push(...curBlocks);
        }
      }
      historyMessages[historyMessages.length - 1] = { ...prev, content: merged };
    } else {
      historyMessages.push(m);
    }
  }

  const initialUserContent = userMessage;
  const messages: Anthropic.MessageParam[] = [...historyMessages, { role: "user", content: initialUserContent }];
  return { agentKey, displayName, log, model, totalBudgetMs, toolDefs, responseLanguage, systemPrompt, transport, messages };
}
