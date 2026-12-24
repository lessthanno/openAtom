import { Logger } from "@nestjs/common";
import type { HookCallback, PostToolUseFailureHookInput, PostToolUseHookInput, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { createLiveToolOutputEmitter, dispatchStudioSandboxTool, sanitizeLiveToolOutput, summarizeToolInput, type ToolName } from "../claude-sdk-runner";
import { isStudioImplMutationToolName } from "@/modules/app/studio-implementation-prompts";
import { type StudioAgentRuntimeRequest } from "../studio-agent-runtime";

export const logger = new Logger("ClaudeAgentSdkRuntime");

export const MCP_SERVER_NAME = "atoms_e2b";

const SSE_TOOL_RESULT_LIMIT = 500;

const toolSchemas = {
  Write: {
    file_path: z.string().describe("Absolute path inside /home/user/app"),
    content: z.string().describe("Complete file content"),
  },
  Read: { file_path: z.string().describe("Absolute path inside /home/user/app") },
  Edit: {
    file_path: z.string().describe("Absolute path inside /home/user/app"),
    old_string: z.string(),
    new_string: z.string(),
  },
  Bash: {
    command: z.string(),
    timeout_ms: z.number().int().positive().optional(),
  },
  Glob: { pattern: z.string() },
  Grep: { pattern: z.string(), path: z.string().optional() },
} as const;

const toolDescriptions: Record<ToolName, string> = {
  Write: "Write a complete file at an absolute path inside the remote E2B sandbox.",
  Read: "Read a text file at an absolute path inside the remote E2B sandbox.",
  Edit: "Replace one exact occurrence in an existing remote E2B sandbox file.",
  Bash: "Run a bounded bash command in the remote E2B sandbox project.",
  Glob: "List remote E2B sandbox files matching a glob pattern.",
  Grep: "Search text inside the remote E2B sandbox project.",
};

export type SdkModule = typeof import("@anthropic-ai/claude-agent-sdk");

function canonicalToolName(name: string): ToolName | null {
  const short = name.startsWith(`mcp__${MCP_SERVER_NAME}__`) ? name.slice(`mcp__${MCP_SERVER_NAME}__`.length) : name;
  return short === "Write" || short === "Read" || short === "Edit" || short === "Bash" || short === "Glob" || short === "Grep" ? short : null;
}

function toolQueueKey(name: ToolName, input: unknown): string {
  return `${name}:${JSON.stringify(input ?? {})}`;
}

function safeToolResponse(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function sdkToolResponseIsError(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return (value as { isError?: unknown }).isError === true;
}

export function setupSdkTools(sdk: SdkModule, request: StudioAgentRuntimeRequest, toolNames: ToolName[]) {
  const agentKey = request.options.agentKey ?? "engineer";
  const pendingToolIds = new Map<string, string[]>();
  const liveEmitters = new Map<string, ReturnType<typeof createLiveToolOutputEmitter>>();
  let wroteSource = false;

  const preToolUse: HookCallback = async (hookInput) => {
    const input = hookInput as PreToolUseHookInput;
    const name = canonicalToolName(input.tool_name);
    if (!name) return { continue: true };
    const queueKey = toolQueueKey(name, input.tool_input);
    pendingToolIds.set(queueKey, [...(pendingToolIds.get(queueKey) ?? []), input.tool_use_id]);
    request.send({
      type: "tool_use",
      agentKey,
      toolUse: { id: input.tool_use_id, name, summary: summarizeToolInput(name, input.tool_input) },
    });
    const filePath = (input.tool_input as Record<string, unknown> | null)?.file_path;
    if ((name === "Write" || name === "Edit") && typeof filePath === "string") request.send({ fileEdit: { path: filePath } });
    return {
      continue: true,
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "openAtom remote sandbox tool" },
    };
  };

  const postToolUse: HookCallback = async (hookInput) => {
    const input = hookInput as PostToolUseHookInput;
    const name = canonicalToolName(input.tool_name);
    if (!name) return { continue: true };
    liveEmitters.get(input.tool_use_id)?.flush();
    liveEmitters.delete(input.tool_use_id);
    request.send({
      type: "tool_result",
      agentKey,
      toolResult: {
        toolUseId: input.tool_use_id,
        name,
        isError: sdkToolResponseIsError(input.tool_response),
        content: safeToolResponse(input.tool_response).slice(0, SSE_TOOL_RESULT_LIMIT),
      },
    });
    if (isStudioImplMutationToolName(name) && !sdkToolResponseIsError(input.tool_response)) wroteSource = true;
    return { continue: true };
  };

  const postToolFailure: HookCallback = async (hookInput) => {
    const input = hookInput as PostToolUseFailureHookInput;
    const name = canonicalToolName(input.tool_name);
    if (!name) return { continue: true };
    liveEmitters.get(input.tool_use_id)?.flush();
    liveEmitters.delete(input.tool_use_id);
    request.send({
      type: "tool_result",
      agentKey,
      toolResult: { toolUseId: input.tool_use_id, name, isError: true, content: input.error.slice(0, SSE_TOOL_RESULT_LIMIT) },
    });
    request.send({ toolError: input.error.slice(0, SSE_TOOL_RESULT_LIMIT) });
    logger.error({
      event: "studio_agent_tool_failed",
      sessionId: request.session.sessionId,
      agentKey,
      toolUseId: input.tool_use_id,
      tool: name,
      input: sanitizeLiveToolOutput(summarizeToolInput(name, input.tool_input)).slice(0, 300),
      error: sanitizeLiveToolOutput(input.error).slice(-2_000),
    });
    return { continue: true };
  };

  const definitions = toolNames.map((name) =>
    sdk.tool(
      name,
      toolDescriptions[name],
      toolSchemas[name],
      async (input) => {
        const queueKey = toolQueueKey(name, input);
        const ids = pendingToolIds.get(queueKey) ?? [];
        const toolUseId = ids.shift();
        if (ids.length > 0) pendingToolIds.set(queueKey, ids);
        else pendingToolIds.delete(queueKey);
        const live = toolUseId && name === "Bash" ? createLiveToolOutputEmitter(request.send, toolUseId, name) : null;
        if (toolUseId && live) liveEmitters.set(toolUseId, live);
        try {
          const output = await dispatchStudioSandboxTool(request.sandbox, request.session, name, input, live?.push);
          const failed = /^\[exit\s+[1-9]\d*\]/.test(output);
          if (failed) {
            logger.warn({
              event: "studio_agent_command_failed",
              sessionId: request.session.sessionId,
              agentKey,
              toolUseId,
              tool: name,
              input: sanitizeLiveToolOutput(summarizeToolInput(name, input)).slice(0, 300),
              output: sanitizeLiveToolOutput(output).slice(-2_000),
            });
          }
          return { content: [{ type: "text" as const, text: output }], ...(failed ? { isError: true } : {}) };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger.error({
            event: "studio_agent_tool_dispatch_failed",
            sessionId: request.session.sessionId,
            agentKey,
            toolUseId,
            tool: name,
            input: sanitizeLiveToolOutput(summarizeToolInput(name, input)).slice(0, 300),
            error: sanitizeLiveToolOutput(message).slice(-2_000),
          });
          return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
        }
      },
      { alwaysLoad: true }
    )
  );
  const mcpServer = sdk.createSdkMcpServer({ name: MCP_SERVER_NAME, version: "1.0.0", tools: definitions, alwaysLoad: true });
  const aliases = Object.fromEntries(toolNames.map((name) => [name, `mcp__${MCP_SERVER_NAME}__${name}`]));
  return { mcpServer, aliases, preToolUse, postToolUse, postToolFailure, liveEmitters, hasWrittenSource: () => wroteSource };
}
