import { ClaudeCliError, type RunEvent } from "../../llm/claude-cli";
import type { AgentPersona, OrchestratorEvent } from "../../types";
import { query, type AgentRuntimeState, type AgentRuntimeRunner, type AgentRuntimeQueryResult } from "../runtime";
import { type ImageAttachmentInput } from "./orchestration-context";

const PERSONA_MODEL = process.env.HARNESS_PERSONA_MODEL || "sonnet";

interface PersonaRunResult {
  full: string;
  state: AgentRuntimeState;
  ok: boolean;
}

// ────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────

export function userFacingCliError(err: ClaudeCliError): string {
  switch (err.reason) {
    case "auth":
      return "openAtom couldn't connect to the AI service. Retry this instruction in a moment.";
    case "quota":
      return "The AI service is temporarily busy. Retry this instruction in a moment.";
    case "cli_missing":
      return "openAtom's build service is temporarily unavailable. Retry this instruction in a moment.";
    default:
      return "openAtom couldn't complete this model request. Your conversation is safe; retry this instruction.";
  }
}

export async function* runPersona(
  persona: AgentPersona,
  userMessage: string,
  mission: string,
  runner: AgentRuntimeRunner,
  state: AgentRuntimeState,
  onStateChange: (state: AgentRuntimeState) => void,
  allowedFetchUrls: string[] = [],
  imageAttachments: ImageAttachmentInput = []
): AsyncGenerator<OrchestratorEvent, PersonaRunResult> {
  yield { type: "agent_enter", agent: persona, mission };
  try {
    const runtimeQuery = query({
      userMessage,
      systemPrompt: persona.systemPrompt,
      ...(allowedFetchUrls.length > 0 ? { allowedFetchUrls } : {}),
      ...(Array.isArray(imageAttachments) && imageAttachments.length > 0 ? { imageAttachments } : {}),
      model: PERSONA_MODEL,
      runner,
      state,
      mode: "query",
      agent: {
        key: persona.key,
        name: persona.name,
        role: persona.role,
        mission,
      },
    });
    while (true) {
      const step = await runtimeQuery.next();
      if (step.done) {
        const result = step.value as AgentRuntimeQueryResult;
        onStateChange(result.state);
        yield { type: "agent_done", agentKey: persona.key };
        return { full: result.text, state: result.state, ok: true };
      }
      const event = step.value as RunEvent;
      if (event.kind === "boot") {
        yield {
          type: "agent_tool",
          agentKey: persona.key,
          tool: "cli.boot",
          state: "running",
          meta: { text: event.text },
        };
      } else if (event.kind === "thinking") {
        // Never publish provider reasoning. Public progress is emitted only
        // from verified lifecycle boundaries in the orchestrator.
      } else if (event.kind === "thinking_end") {
        // Never publish provider reasoning metadata.
      } else if (event.kind === "tool_start") {
        yield {
          type: "agent_tool",
          agentKey: persona.key,
          tool: event.name,
          state: "running",
          meta: {
            toolUseId: event.id,
            ...(event.summary ? { summary: event.summary } : {}),
            ...(event.input !== undefined ? { input: event.input } : {}),
          },
        };
      } else if (event.kind === "tool_end") {
        yield {
          type: "agent_tool",
          agentKey: persona.key,
          tool: event.name,
          state: event.isError ? "error" : "done",
          meta: {
            toolUseId: event.id,
            ...(event.resultText ? { text: event.resultText } : {}),
          },
        };
      } else if (event.kind === "llm_call") {
        // Charge anchor — surfaces the upstream generation_id so the
        // consumer (service) writes a PENDING llm_charges row.
        yield {
          type: "llm_call",
          agentKey: persona.key,
          generationId: event.generationId,
        };
      } else if (event.kind === "token") {
        yield { type: "agent_speak", agentKey: persona.key, content: event.text };
      }
    }
  } catch (err) {
    if (err instanceof ClaudeCliError && err.reason === "cancelled") throw err;
    // Surface the failure on the persona's own bubble so the user sees which
    // agent broke, instead of the whole orchestrator throwing and the runner
    // exiting silently (which is what made the eng step look "stuck").
    const message = err instanceof Error ? err.message : String(err);
    yield {
      type: "agent_tool",
      agentKey: persona.key,
      tool: "cli.error",
      state: "error",
      meta: { message },
    };
  }
  yield { type: "agent_done", agentKey: persona.key };
  return { full: "", state, ok: false };
}
