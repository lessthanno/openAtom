import { currentImplTurnMessages, lastAssistantCompletionText } from "./source-mutations";

export function extractImplSummary(messages: unknown[], stopReason: string): string {
  const parts: string[] = [];

  if (stopReason && stopReason !== "end_turn") {
    parts.push(`Previous run stop reason: ${stopReason}`);
  }

  // Collect failed command outputs (exit code != 0).
  const failedOutputs: string[] = [];
  for (const msg of currentImplTurnMessages(messages)) {
    if (!msg || typeof msg !== "object" || (msg as { role?: unknown }).role !== "user" || !Array.isArray((msg as { content?: unknown }).content)) continue;
    for (const block of (msg as { content: unknown[] }).content) {
      if (
        !block ||
        typeof block !== "object" ||
        (block as { type?: unknown }).type !== "tool_result" ||
        typeof (block as { content?: unknown }).content !== "string"
      )
        continue;
      const content = (block as { content: string }).content;
      if (content.includes("[exit ") && !content.includes("[exit 0]")) {
        failedOutputs.push(content.slice(0, 400));
      }
    }
  }
  if (failedOutputs.length > 0) {
    parts.push("Commands that failed last turn:\n" + failedOutputs.slice(-3).join("\n---\n"));
  }

  const completionText = lastAssistantCompletionText(messages);
  if (completionText) parts.push("What the previous Impl concluded:\n" + completionText.slice(0, 600));

  return parts.join("\n\n").slice(0, 1800);
}

export interface PersistedRuntimeMessage {
  role: "user" | "assistant";
  content: string;
  agentKey?: string;
  agentName?: string;
}

export interface PersistedRuntimeToolArtifact {
  agentKey: string;
  toolName: string;
  state: "running" | "done" | "error";
  summary?: string;
  text?: string;
}

export interface PersistedRuntimeContextWindow {
  plannerIntent?: string | null;
  plannerRationale?: string | null;
  roster?: Array<{ personaKey: string; mission: string }> | null;
  lastUserMessage?: string | null;
  builtAgentName?: string | null;
}

export interface PersistedStudioRuntimeState {
  queryMode?: "query" | "loop" | null;
  activePersona?: {
    key: string;
    name: string;
    role: string;
    mission?: string;
  } | null;
  pendingQuestion?: {
    requestId: string;
    agentKey: string;
    questions: Array<{ id: string; q: string; type: "choice" | "text" }>;
  } | null;
  summary?: string | null;
  contextWindow?: PersistedRuntimeContextWindow | null;
  messages?: PersistedRuntimeMessage[];
  toolArtifacts?: PersistedRuntimeToolArtifact[];
}

export type BuildTurnHistoryMessage = {
  role: "user" | "assistant";
  content: string;
};

export function normalizeStudioInstruction(message: string): string {
  return message.trim().replace(/\s+/g, " ");
}

export function isContextDependentStudioConfirmation(message: string): boolean {
  const normalized = normalizeStudioInstruction(message)
    .toLowerCase()
    .replace(/[.!！。?？,，]+$/g, "");
  return /^(?:yes|yep|yeah|ok|okay|sure|go ahead|do it|proceed|continue|sounds good|可以|好|好的|确认|继续|继续吧|执行|执行吧|没问题|就这样)$/.test(normalized);
}

/**
 * Historical turns remain visible in Studio, but they are not automatically
 * executable by the coding runtime. A substantive new request is complete on
 * its own. A short confirmation may inherit only the latest assistant proposal
 * and never an older user action request.
 */

export function selectStudioImplementationHistory(currentMessage: string, history: readonly BuildTurnHistoryMessage[]): BuildTurnHistoryMessage[] {
  if (!isContextDependentStudioConfirmation(currentMessage)) return [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const candidate = history[index];
    if (candidate?.role !== "assistant") continue;
    const content = candidate.content.trim();
    if (content) return [{ role: "assistant", content: content.slice(-4_000) }];
  }
  return [];
}

export type ImplAttemptSummaryEnvelope = {
  version: 1;
  request: string;
  summary: string;
};

export function serializeImplAttemptSummary(request: string, summary: string): string {
  const envelope: ImplAttemptSummaryEnvelope = {
    version: 1,
    request: normalizeStudioInstruction(request).slice(0, 4_000),
    summary: summary.trim().slice(0, 1_800),
  };
  return JSON.stringify(envelope);
}

export function implAttemptSummaryForRequest(raw: string, currentRequest: string): string {
  try {
    const parsed = JSON.parse(raw) as Partial<ImplAttemptSummaryEnvelope>;
    if (parsed.version !== 1 || typeof parsed.request !== "string" || typeof parsed.summary !== "string") return "";
    if (parsed.request !== normalizeStudioInstruction(currentRequest)) return "";
    return parsed.summary.trim().slice(0, 1_800);
  } catch {
    // Legacy summaries were not bound to an instruction and can replay a
    // superseded failed request. Keep the file as history, but never execute it.
    return "";
  }
}
