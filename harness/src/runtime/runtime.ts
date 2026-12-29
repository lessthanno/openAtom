import type { RunClaudeOptions, RunEvent } from "../llm/claude-cli";
import type { AgentPersona, AgentQuestion, Message } from "../types";

export type AgentRuntimeMode = "query" | "loop";

export interface AgentRuntimeActivePersona {
  key: string;
  name: string;
  role: string;
  mission?: string;
}

export interface AgentRuntimeToolArtifact {
  agentKey: string;
  toolName: string;
  state: "running" | "done" | "error";
  id?: string;
  summary?: string;
  text?: string;
}

export interface AgentRuntimeContextWindow {
  plannerIntent?: string;
  plannerRationale?: string;
  roster?: Array<{ personaKey: string; mission: string }>;
  lastUserMessage?: string;
}

export interface AgentRuntimePendingQuestion {
  requestId: string;
  agentKey: string;
  questions: AgentQuestion[];
}

export interface AgentRuntimeState {
  sessionId?: string;
  queryMode: AgentRuntimeMode | null;
  messages: Message[];
  contextWindow: AgentRuntimeContextWindow | null;
  summary: string | null;
  activePersona: AgentRuntimeActivePersona | null;
  pendingQuestion: AgentRuntimePendingQuestion | null;
  toolArtifacts: AgentRuntimeToolArtifact[];
}

export type AgentRuntimeRunner = (userPrompt: string, systemPrompt: string, options?: RunClaudeOptions) => AsyncGenerator<RunEvent>;

export interface AgentRuntimeQueryRequest {
  userMessage: string;
  /** Keep internal instructions out of the saved conversation and subsequent language detection. */
  rawInput?: string;
  responseLanguage?: RunClaudeOptions["responseLanguage"];
  systemPrompt: string;
  /**
   * Leading slice of `systemPrompt` the SDK runner should wrap in a
   * cache_control block. Ignored by the CLI runner. (C2b: SKILL.md
   * pipeline retired; field kept as a generic prefix-cache hook.)
   */
  cacheablePrefix?: string;
  allowedFetchUrls?: string[];
  imageAttachments?: RunClaudeOptions["imageAttachments"];
  model?: string;
  runner: AgentRuntimeRunner;
  state?: AgentRuntimeState;
  mode?: AgentRuntimeMode;
  agent?: Pick<AgentPersona, "key" | "name" | "role"> & { mission?: string };
}

export interface AgentRuntimeQueryResult {
  text: string;
  state: AgentRuntimeState;
}

export interface AgentRuntimeLoopRequest<TResult> {
  initialUserMessage: string;
  systemPrompt: string;
  model?: string;
  runner: AgentRuntimeRunner;
  state?: AgentRuntimeState;
  agent?: Pick<AgentPersona, "key" | "name" | "role"> & { mission?: string };
  maxRounds: number;
  afterEach: (
    result: AgentRuntimeQueryResult & { round: number }
  ) =>
    | Promise<{ done: true; value: TResult; state?: AgentRuntimeState } | { done: false; nextUserMessage: string; state?: AgentRuntimeState }>
    | { done: true; value: TResult; state?: AgentRuntimeState }
    | { done: false; nextUserMessage: string; state?: AgentRuntimeState };
}

export interface AgentRuntimeLoopResult<TResult> {
  value: TResult | null;
  state: AgentRuntimeState;
}

export function createRuntimeState(seed: Partial<AgentRuntimeState> = {}): AgentRuntimeState {
  return {
    ...(seed.sessionId ? { sessionId: seed.sessionId } : {}),
    queryMode: seed.queryMode ?? null,
    messages: Array.isArray(seed.messages) ? [...seed.messages] : [],
    contextWindow: seed.contextWindow ? { ...seed.contextWindow } : null,
    summary: seed.summary ?? null,
    activePersona: seed.activePersona ? { ...seed.activePersona } : null,
    pendingQuestion: seed.pendingQuestion
      ? {
          ...seed.pendingQuestion,
          questions: [...seed.pendingQuestion.questions],
        }
      : null,
    toolArtifacts: Array.isArray(seed.toolArtifacts) ? [...seed.toolArtifacts] : [],
  };
}

function trimMessages(messages: Message[], max = 12): Message[] {
  return messages.slice(-max);
}

function trimArtifacts(artifacts: AgentRuntimeToolArtifact[], max = 30): AgentRuntimeToolArtifact[] {
  return artifacts.slice(-max);
}

function summarizeText(text: string): string | null {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.slice(0, 240);
}

function upsertArtifact(state: AgentRuntimeState, artifact: AgentRuntimeToolArtifact): void {
  const idx = artifact.id ? state.toolArtifacts.findIndex((item) => item.id === artifact.id) : -1;
  if (idx >= 0) {
    state.toolArtifacts[idx] = {
      ...state.toolArtifacts[idx],
      ...artifact,
    };
  } else {
    state.toolArtifacts.push(artifact);
    state.toolArtifacts = trimArtifacts(state.toolArtifacts);
  }
}

export async function* query(request: AgentRuntimeQueryRequest): AsyncGenerator<RunEvent, AgentRuntimeQueryResult> {
  const state = createRuntimeState(request.state);
  state.queryMode = request.mode ?? "query";
  state.pendingQuestion = null;
  if (request.agent) {
    state.activePersona = {
      key: request.agent.key,
      name: request.agent.name,
      role: request.agent.role,
      ...(request.agent.mission ? { mission: request.agent.mission } : {}),
    };
  }
  const rawInput = request.rawInput ?? request.userMessage;
  state.messages.push({ role: "user", content: rawInput });
  state.messages = trimMessages(state.messages);
  state.contextWindow = {
    ...(state.contextWindow ?? {}),
    lastUserMessage: rawInput,
  };

  let text = "";
  for await (const event of request.runner(request.userMessage, request.systemPrompt, {
    ...(request.responseLanguage ? { responseLanguage: request.responseLanguage } : {}),
    ...(request.model ? { model: request.model } : {}),
    ...(request.cacheablePrefix ? { cacheablePrefix: request.cacheablePrefix } : {}),
    ...(request.allowedFetchUrls ? { allowedFetchUrls: request.allowedFetchUrls } : {}),
    ...(request.imageAttachments ? { imageAttachments: request.imageAttachments } : {}),
  })) {
    if (event.kind === "token") {
      text += event.text;
    } else if (event.kind === "tool_start") {
      upsertArtifact(state, {
        agentKey: request.agent?.key ?? "runtime",
        toolName: event.name,
        state: "running",
        id: event.id,
        ...(event.summary ? { summary: event.summary } : {}),
      });
    } else if (event.kind === "tool_end") {
      upsertArtifact(state, {
        agentKey: request.agent?.key ?? "runtime",
        toolName: event.name,
        state: event.isError ? "error" : "done",
        id: event.id,
        ...(event.resultText ? { text: event.resultText } : {}),
      });
    }
    yield event;
  }

  state.messages.push({ role: "assistant", content: text });
  state.messages = trimMessages(state.messages);
  state.summary = summarizeText(text) ?? state.summary;
  return { text, state };
}

export async function* loop<TResult>(request: AgentRuntimeLoopRequest<TResult>): AsyncGenerator<RunEvent, AgentRuntimeLoopResult<TResult>> {
  let state = createRuntimeState(request.state);
  state.queryMode = "loop";
  let userMessage = request.initialUserMessage;

  for (let round = 0; round < request.maxRounds; round++) {
    const result = yield* query({
      userMessage,
      systemPrompt: request.systemPrompt,
      runner: request.runner,
      state,
      mode: "loop",
      ...(request.model ? { model: request.model } : {}),
      ...(request.agent ? { agent: request.agent } : {}),
    });
    state = result.state;
    const decision = await request.afterEach({ ...result, round });
    if (decision.done) {
      state = createRuntimeState(decision.state ?? state);
      return { value: decision.value, state };
    }
    state = createRuntimeState(decision.state ?? state);
    userMessage = decision.nextUserMessage;
  }

  return { value: null, state };
}
