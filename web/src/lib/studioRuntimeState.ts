import { canonicalizeProductIdentity } from "@/lib/agentIdentity";

export interface RuntimePersonaSnap {
  key: string;
  name: string;
  role: string;
  initial: string;
  color: string;
  mission?: string;
}

export interface RuntimeQuestionSnap {
  requestId: string;
  agentKey: string;
  questions: Array<{ id: string; q: string; type: "choice" | "text"; options?: string[] }>;
}

export interface RuntimeMessageSnap {
  role: "user" | "assistant";
  content: string;
  agentKey?: string;
  agentName?: string;
}

export interface RuntimeToolArtifact {
  agentKey: string;
  toolName: string;
  state: "running" | "done" | "error";
  id?: string;
  summary?: string;
  text?: string;
}

export interface RuntimeContextWindow {
  plannerIntent?: string | null;
  plannerRationale?: string | null;
  roster?: Array<{ personaKey: string; mission: string }> | null;
  lastUserMessage?: string | null;
  builtAgentName?: string | null;
}

export interface StudioRuntimeState {
  version: 1;
  queryMode: "query" | "loop" | null;
  activePersona: RuntimePersonaSnap | null;
  pendingQuestion: RuntimeQuestionSnap | null;
  lastEventId: number | null;
  previewUrl: string | null;
  contextWindow: RuntimeContextWindow | null;
  messages: RuntimeMessageSnap[];
  summary: string | null;
  toolArtifacts: RuntimeToolArtifact[];
}

export function normalizeRuntimeState(input: unknown): StudioRuntimeState {
  if (!input || typeof input !== "object") {
    return {
      version: 1,
      queryMode: null,
      activePersona: null,
      pendingQuestion: null,
      lastEventId: null,
      previewUrl: null,
      contextWindow: null,
      messages: [],
      summary: null,
      toolArtifacts: [],
    };
  }
  const record = input as Record<string, unknown>;
  const queryMode = record.queryMode === "query" || record.queryMode === "loop" ? record.queryMode : null;
  const activePersonaRaw = record.activePersona && typeof record.activePersona === "object" ? (record.activePersona as Record<string, unknown>) : null;
  const activePersona =
    activePersonaRaw &&
    typeof activePersonaRaw.key === "string" &&
    typeof activePersonaRaw.name === "string" &&
    typeof activePersonaRaw.role === "string" &&
    typeof activePersonaRaw.initial === "string" &&
    typeof activePersonaRaw.color === "string"
      ? canonicalizeProductIdentity({
          key: activePersonaRaw.key,
          name: activePersonaRaw.name,
          role: activePersonaRaw.role,
          initial: activePersonaRaw.initial,
          color: activePersonaRaw.color,
          ...(typeof activePersonaRaw.mission === "string" ? { mission: activePersonaRaw.mission } : {}),
        })
      : null;
  const pendingQuestionRaw = record.pendingQuestion && typeof record.pendingQuestion === "object" ? (record.pendingQuestion as Record<string, unknown>) : null;
  const pendingQuestion =
    pendingQuestionRaw &&
    typeof pendingQuestionRaw.requestId === "string" &&
    typeof pendingQuestionRaw.agentKey === "string" &&
    Array.isArray(pendingQuestionRaw.questions)
      ? {
          requestId: pendingQuestionRaw.requestId,
          agentKey: pendingQuestionRaw.agentKey,
          questions: pendingQuestionRaw.questions
            .map((question) => {
              if (!question || typeof question !== "object") return null;
              const q = question as Record<string, unknown>;
              if (typeof q.id !== "string" || typeof q.q !== "string" || (q.type !== "choice" && q.type !== "text")) {
                return null;
              }
              return {
                id: q.id,
                q: q.q,
                type: q.type,
                ...(Array.isArray(q.options)
                  ? {
                      options: q.options.filter((option: unknown): option is string => typeof option === "string"),
                    }
                  : {}),
              };
            })
            .filter((question): question is RuntimeQuestionSnap["questions"][number] => question !== null),
        }
      : null;
  const rawLastEventId = record.lastEventId;
  const lastEventId = typeof rawLastEventId === "number" && Number.isFinite(rawLastEventId) && rawLastEventId >= 0 ? rawLastEventId : null;
  const contextWindowRaw = record.contextWindow && typeof record.contextWindow === "object" ? (record.contextWindow as Record<string, unknown>) : null;
  const contextWindow = contextWindowRaw
    ? {
        ...(typeof contextWindowRaw.plannerIntent === "string" ? { plannerIntent: contextWindowRaw.plannerIntent } : {}),
        ...(typeof contextWindowRaw.plannerRationale === "string" ? { plannerRationale: contextWindowRaw.plannerRationale } : {}),
        ...(Array.isArray(contextWindowRaw.roster)
          ? {
              roster: contextWindowRaw.roster
                .map((step) => {
                  if (!step || typeof step !== "object") return null;
                  const record = step as Record<string, unknown>;
                  return typeof record.personaKey === "string" && typeof record.mission === "string"
                    ? {
                        personaKey: record.personaKey,
                        mission: record.mission,
                      }
                    : null;
                })
                .filter((step): step is NonNullable<RuntimeContextWindow["roster"]>[number] => step !== null),
            }
          : {}),
        ...(typeof contextWindowRaw.lastUserMessage === "string" ? { lastUserMessage: contextWindowRaw.lastUserMessage } : {}),
        ...(typeof contextWindowRaw.builtAgentName === "string" ? { builtAgentName: contextWindowRaw.builtAgentName } : {}),
      }
    : null;
  const summary = typeof record.summary === "string" ? record.summary : null;
  const messages = Array.isArray(record.messages)
    ? record.messages
        .map((message) => {
          if (!message || typeof message !== "object") return null;
          const snap = message as Record<string, unknown>;
          if ((snap.role !== "user" && snap.role !== "assistant") || typeof snap.content !== "string") {
            return null;
          }
          return {
            role: snap.role,
            content: snap.content,
            ...(typeof snap.agentKey === "string" ? { agentKey: snap.agentKey } : {}),
            ...(typeof snap.agentName === "string" ? { agentName: snap.agentName } : {}),
          };
        })
        .filter((message): message is RuntimeMessageSnap => message !== null)
    : [];
  const toolArtifacts = Array.isArray(record.toolArtifacts)
    ? record.toolArtifacts
        .map((tool) => {
          if (!tool || typeof tool !== "object") return null;
          const artifact = tool as Record<string, unknown>;
          if (
            typeof artifact.agentKey !== "string" ||
            typeof artifact.toolName !== "string" ||
            (artifact.state !== "running" && artifact.state !== "done" && artifact.state !== "error")
          ) {
            return null;
          }
          return {
            agentKey: artifact.agentKey,
            toolName: artifact.toolName,
            state: artifact.state,
            ...(typeof artifact.id === "string" ? { id: artifact.id } : {}),
            ...(typeof artifact.summary === "string" ? { summary: artifact.summary } : {}),
            ...(typeof artifact.text === "string" ? { text: artifact.text } : {}),
          };
        })
        .filter((tool): tool is RuntimeToolArtifact => tool !== null)
    : [];
  return {
    version: 1,
    queryMode,
    activePersona,
    pendingQuestion,
    lastEventId,
    previewUrl: typeof record.previewUrl === "string" ? record.previewUrl : null,
    contextWindow,
    messages,
    summary,
    toolArtifacts,
  };
}
