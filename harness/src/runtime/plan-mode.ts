import type Anthropic from "@anthropic-ai/sdk";
import type { Decision } from "@atoms-demo/decision-primitive";
import { studioAgentDecision } from "../events/studio-event-builders";
import type { OrchestratorEvent, OrchestratorRequest } from "../types";
import type { OrchestratorOptions } from "./orchestrator";
import { type PlanModeLlmClient, cancellationRequested, defaultClient, createPlanModeMessage, PlanModeCancelledError } from "./planning/plan-client";
import { SPEC_ARCHITECT_PROMPT, TOOLS } from "./planning/instructions";

const MAX_ROUNDS = 10;

export async function* planMode(
  request: OrchestratorRequest,
  options: OrchestratorOptions & { llmClient?: PlanModeLlmClient } = {}
): AsyncGenerator<OrchestratorEvent, void, unknown> {
  const agentKey = "spec-architect";
  const isCancelled = async (): Promise<boolean> => cancellationRequested(options.isCancellationRequested);

  if (await isCancelled()) return;

  let client: PlanModeLlmClient;
  try {
    client = options.llmClient ?? defaultClient();
  } catch (err) {
    yield {
      type: "agent_speak",
      agentKey,
      content: err instanceof Error ? err.message : String(err),
    };
    yield { type: "agent_done", agentKey, summary: "plan-mode missing api key" };
    return;
  }

  const messages: Anthropic.Messages.MessageParam[] = [{ role: "user", content: request.input }];

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    if (await isCancelled()) return;
    let response: Anthropic.Messages.Message;
    try {
      response = await createPlanModeMessage(
        client,
        {
          model: process.env.PLAN_MODE_MODEL ?? process.env.ANTHROPIC_DEFAULT_SONNET_MODEL ?? "anthropic/claude-sonnet-4.6",
          max_tokens: 2048,
          system: SPEC_ARCHITECT_PROMPT,
          messages,
          tools: TOOLS,
        },
        options.isCancellationRequested
      );
    } catch (err) {
      if (err instanceof PlanModeCancelledError || (await isCancelled())) return;
      yield {
        type: "error",
        message: `plan-mode LLM call failed: ${err instanceof Error ? err.message : String(err)}`,
      };
      return;
    }
    if (await isCancelled()) return;

    for (const block of response.content) {
      if (await isCancelled()) return;
      if (block.type === "text" && block.text) {
        yield { type: "agent_speak", agentKey, content: block.text };
      }
    }

    const toolUses = response.content.filter((b): b is Anthropic.Messages.ToolUseBlock => b.type === "tool_use");

    if (toolUses.length === 0) {
      yield {
        type: "agent_done",
        agentKey,
        summary: "plan-mode ended (no tool call)",
      };
      return;
    }

    messages.push({ role: "assistant", content: response.content });
    const toolResults: Anthropic.Messages.ToolResultBlockParam[] = [];

    for (const tool of toolUses) {
      if (await isCancelled()) return;
      if (tool.name === "finish") {
        const summary = (tool.input as { summary?: unknown } | null)?.summary;
        yield {
          type: "agent_done",
          agentKey,
          summary: typeof summary === "string" ? summary : "plan-mode done",
        };
        return;
      }

      if (tool.name === "write_file" || tool.name === "run_bash") {
        if (!options.executeTool) {
          toolResults.push({
            type: "tool_result",
            tool_use_id: tool.id,
            content: `ERROR: ${tool.name} unavailable (no executeTool wired)`,
            is_error: true,
          });
          continue;
        }
        yield {
          type: "agent_tool",
          agentKey,
          tool: tool.name,
          state: "running",
          meta: { toolUseId: tool.id, input: tool.input },
        };
        if (await isCancelled()) return;
        let outcome: { result: string; isError?: boolean };
        try {
          outcome = await options.executeTool(tool.name, tool.input);
        } catch (err) {
          outcome = {
            result: err instanceof Error ? err.message : String(err),
            isError: true,
          };
        }
        if (await isCancelled()) return;
        yield {
          type: "agent_tool",
          agentKey,
          tool: tool.name,
          state: outcome.isError ? "error" : "done",
          meta: { toolUseId: tool.id, text: outcome.result },
        };
        toolResults.push({
          type: "tool_result",
          tool_use_id: tool.id,
          content: outcome.result,
          ...(outcome.isError ? { is_error: true } : {}),
        });
        continue;
      }

      if (tool.name !== "emit_decision") {
        toolResults.push({
          type: "tool_result",
          tool_use_id: tool.id,
          content: `ERROR: unknown tool "${tool.name}"`,
          is_error: true,
        });
        continue;
      }

      const decision = (tool.input as { decision?: Decision } | null)?.decision;
      if (!decision || typeof decision !== "object" || !decision.id || !decision.type) {
        toolResults.push({
          type: "tool_result",
          tool_use_id: tool.id,
          content: "ERROR: malformed decision payload (need {type,id,prompt,...})",
          is_error: true,
        });
        continue;
      }

      yield studioAgentDecision(agentKey, decision);
      if (await isCancelled()) return;

      if (!options.awaitAnswer) {
        yield {
          type: "agent_done",
          agentKey,
          summary: "plan-mode: no awaitAnswer wired (test mode)",
        };
        return;
      }

      let answer: unknown;
      try {
        answer = await options.awaitAnswer(decision.id);
      } catch (err) {
        yield {
          type: "error",
          message: `plan-mode await failed: ${err instanceof Error ? err.message : String(err)}`,
        };
        return;
      }
      if (await isCancelled()) return;

      toolResults.push({
        type: "tool_result",
        tool_use_id: tool.id,
        content: typeof answer === "string" ? answer : JSON.stringify(answer),
      });
    }

    if (await isCancelled()) return;
    if (toolResults.length === 0) break;
    messages.push({ role: "user", content: toolResults });
  }

  if (await isCancelled()) return;
  yield {
    type: "agent_done",
    agentKey,
    summary: `plan-mode hit max rounds (${MAX_ROUNDS}) — bail out`,
  };
}

export type { PlanModeLlmClient } from "./planning/plan-client";
export type { PlanModeLlmRequestOptions } from "./planning/plan-client";
