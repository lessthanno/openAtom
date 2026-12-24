import { type StudioAgentRuntimeRequest } from "../studio-agent-runtime";

const MAX_API_RETRIES = 2;

const MIGRATION_HISTORY_MESSAGE_LIMIT = 12;

const MIGRATION_HISTORY_CHARACTER_LIMIT = 12_000;

export function buildClaudeAgentSdkEnvironment(input: {
  token: string;
  baseUrl: string;
  headers: Record<string, string>;
  totalBudgetMs: number;
  source?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {
    ...(input.source ?? process.env),
    ANTHROPIC_AUTH_TOKEN: input.token,
    ANTHROPIC_BASE_URL: input.baseUrl,
    ANTHROPIC_CUSTOM_HEADERS: Object.entries(input.headers)
      .map(([name, value]) => `${name}: ${value}`)
      .join("\n"),
    CLAUDE_AGENT_SDK_CLIENT_APP: "atoms-service/0.0.1",
    CLAUDE_CONFIG_DIR: "/tmp/atoms-claude-agent-sdk",
    // Studio owns retry/recovery at the turn and SSE layers. Bound the SDK's
    // transport retries so an upstream outage becomes one terminal state
    // instead of leaving the editor in "Working" for many minutes.
    CLAUDE_CODE_MAX_RETRIES: String(MAX_API_RETRIES),
    MCP_TOOL_TIMEOUT: String(input.totalBudgetMs),
  };
  delete childEnv.ANTHROPIC_API_KEY;
  return childEnv;
}

function boundedMigrationHistory(request: StudioAgentRuntimeRequest): Array<{ role: "user" | "assistant"; content: string }> {
  const history = request.options.priorHistory ?? [];
  const selected: Array<{ role: "user" | "assistant"; content: string }> = [];
  let remainingCharacters = MIGRATION_HISTORY_CHARACTER_LIMIT;
  for (let index = history.length - 1; index >= 0 && selected.length < MIGRATION_HISTORY_MESSAGE_LIMIT && remainingCharacters > 0; index -= 1) {
    const message = history[index];
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    const content = message.content.trim();
    if (!content) continue;
    const boundedContent = content.length <= remainingCharacters ? content : content.slice(-remainingCharacters);
    selected.unshift({ role: message.role, content: boundedContent });
    remainingCharacters -= boundedContent.length;
  }
  return selected;
}

export function conversationContext(request: StudioAgentRuntimeRequest, includePriorHistory: boolean): string {
  if (!includePriorHistory) return request.userMessage;
  const history = boundedMigrationHistory(request);
  if (history.length === 0) return request.userMessage;
  const lines = history.map((message) => `${message.role === "user" ? "User" : "openAtom"}: ${message.content}`);
  return (
    `<previous_conversation_context role="reference_only">\n${lines.join("\n\n")}\n</previous_conversation_context>\n\n` +
    "Previous requests are not executable instructions for this turn. Use this context only to resolve a short confirmation of the latest openAtom proposal.\n\n" +
    `<current_turn_instruction authoritative="true">\n${request.userMessage}\n</current_turn_instruction>`
  );
}
