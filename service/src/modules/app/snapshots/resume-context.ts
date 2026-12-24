import { type AgentQuestion, type AgentRuntimeState } from "@atoms-demo/harness";
import { PersistedRuntimeMessage, PersistedRuntimeToolArtifact, PersistedStudioRuntimeState } from "../studio-turn-support";
import { type StudioSnapshotResources } from "./resources";

export async function loadPersistedStudioResumeData(
  resources: StudioSnapshotResources,
  sessionRef: string
): Promise<{ prompt: string | null; runtimeState: AgentRuntimeState | null }> {
  const ref = sessionRef.trim();
  if (!ref) return { prompt: null, runtimeState: null };
  const row = await resources.prisma.buildSession.findFirst({
    where: {
      OR: [{ id: ref }, { runtimeSessionId: ref }],
    },
    select: {
      runtimeState: true,
      builtAgentName: true,
      builtAgentDesc: true,
    },
    orderBy: { updatedAt: "desc" },
  });
  if (!row?.runtimeState || typeof row.runtimeState !== "object") {
    return { prompt: null, runtimeState: null };
  }

  const state = row.runtimeState as PersistedStudioRuntimeState;
  const lines: string[] = [];
  if (typeof state.summary === "string" && state.summary.trim()) {
    lines.push(`Session summary: ${state.summary.trim()}`);
  }
  if (row.builtAgentName?.trim()) {
    lines.push(`Current app name: ${row.builtAgentName.trim()}`);
  }
  if (row.builtAgentDesc?.trim()) {
    lines.push(`Current app description: ${row.builtAgentDesc.trim()}`);
  }
  if (state.queryMode === "query" || state.queryMode === "loop") {
    lines.push(`Resume mode: ${state.queryMode}`);
  }
  if (state.activePersona?.name?.trim()) {
    const mission = state.activePersona.mission?.trim();
    lines.push(`Active persona before reopen: ${state.activePersona.name.trim()}${mission ? ` (${mission})` : ""}`);
  }
  const contextWindow = state.contextWindow && typeof state.contextWindow === "object" ? state.contextWindow : null;
  if (contextWindow?.plannerIntent?.trim()) {
    lines.push(`Planner intent: ${contextWindow.plannerIntent.trim()}`);
  }
  if (contextWindow?.plannerRationale?.trim()) {
    lines.push(`Planner rationale: ${contextWindow.plannerRationale.trim()}`);
  }
  if (contextWindow?.builtAgentName?.trim() && contextWindow.builtAgentName !== row.builtAgentName) {
    lines.push(`Runtime app name: ${contextWindow.builtAgentName.trim()}`);
  }
  if (contextWindow?.lastUserMessage?.trim()) {
    lines.push(`Last user message before reopen: ${contextWindow.lastUserMessage.trim()}`);
  }
  if (Array.isArray(contextWindow?.roster) && contextWindow!.roster!.length > 0) {
    const roster = contextWindow!
      .roster!.slice(0, 6)
      .map((step) => `${step.personaKey}: ${step.mission}`)
      .join(" | ");
    if (roster) lines.push(`Planned roster: ${roster}`);
  }

  if (state.pendingQuestion?.questions?.length) {
    const pending = state.pendingQuestion.questions
      .map((question) => question.q.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join(" | ");
    if (pending) {
      lines.push(`Pending unanswered question before reopen: ${pending}. If the user's new message answers this, use it as the continuation.`);
    }
  }

  const messages = Array.isArray(state.messages) ? state.messages : [];
  if (messages.length > 0) {
    const recent = messages
      .slice(-6)
      .map((message) => {
        const speaker = message.role === "assistant" ? message.agentName?.trim() || message.agentKey?.trim() || "assistant" : "user";
        return `- ${speaker}: ${message.content.trim().slice(0, 220)}`;
      })
      .join("\n");
    if (recent) {
      lines.push("Recent persisted conversation:");
      lines.push(recent);
    }
  }

  const artifacts = Array.isArray(state.toolArtifacts) ? state.toolArtifacts : [];
  if (artifacts.length > 0) {
    const recentArtifacts = artifacts
      .slice(-6)
      .map((artifact) => {
        const detail = artifact.summary?.trim() || artifact.text?.trim().slice(0, 120) || "";
        return `- ${artifact.agentKey}.${artifact.toolName} [${artifact.state}]${detail ? ` ${detail}` : ""}`;
      })
      .join("\n");
    if (recentArtifacts) {
      lines.push("Recent persisted tool outcomes:");
      lines.push(recentArtifacts);
    }
  }

  const runtimeState: AgentRuntimeState = {
    queryMode: state.queryMode === "query" || state.queryMode === "loop" ? state.queryMode : null,
    summary: typeof state.summary === "string" && state.summary.trim() ? state.summary.trim() : null,
    messages: messages
      .filter((message): message is PersistedRuntimeMessage => (message.role === "user" || message.role === "assistant") && typeof message.content === "string")
      .map((message) => ({
        role: message.role,
        content: message.content,
      })),
    contextWindow: contextWindow
      ? {
          ...(contextWindow.plannerIntent?.trim() ? { plannerIntent: contextWindow.plannerIntent.trim() } : {}),
          ...(contextWindow.plannerRationale?.trim() ? { plannerRationale: contextWindow.plannerRationale.trim() } : {}),
          ...(contextWindow.lastUserMessage?.trim() ? { lastUserMessage: contextWindow.lastUserMessage.trim() } : {}),
          ...(Array.isArray(contextWindow.roster)
            ? {
                roster: contextWindow.roster
                  .filter(
                    (step): step is { personaKey: string; mission: string } => !!step && typeof step.personaKey === "string" && typeof step.mission === "string"
                  )
                  .map((step) => ({
                    personaKey: step.personaKey,
                    mission: step.mission,
                  })),
              }
            : {}),
        }
      : null,
    activePersona:
      state.activePersona &&
      typeof state.activePersona.key === "string" &&
      typeof state.activePersona.name === "string" &&
      typeof state.activePersona.role === "string"
        ? {
            key: state.activePersona.key,
            name: state.activePersona.name,
            role: state.activePersona.role,
            ...(state.activePersona.mission?.trim() ? { mission: state.activePersona.mission.trim() } : {}),
          }
        : null,
    pendingQuestion:
      state.pendingQuestion &&
      typeof state.pendingQuestion.requestId === "string" &&
      typeof state.pendingQuestion.agentKey === "string" &&
      Array.isArray(state.pendingQuestion.questions)
        ? {
            requestId: state.pendingQuestion.requestId,
            agentKey: state.pendingQuestion.agentKey,
            questions: state.pendingQuestion.questions
              .filter(
                (question): question is AgentQuestion =>
                  !!question && typeof question.id === "string" && typeof question.q === "string" && (question.type === "choice" || question.type === "text")
              )
              .map((question) => ({
                id: question.id,
                q: question.q,
                type: question.type,
                ...(Array.isArray(question.options)
                  ? {
                      options: question.options.filter((option: unknown): option is string => typeof option === "string"),
                    }
                  : {}),
              })),
          }
        : null,
    toolArtifacts: artifacts
      .filter(
        (artifact): artifact is PersistedRuntimeToolArtifact =>
          !!artifact &&
          typeof artifact.agentKey === "string" &&
          typeof artifact.toolName === "string" &&
          (artifact.state === "running" || artifact.state === "done" || artifact.state === "error")
      )
      .map((artifact) => ({
        agentKey: artifact.agentKey,
        toolName: artifact.toolName,
        state: artifact.state,
        ...(artifact.summary?.trim() ? { summary: artifact.summary.trim() } : {}),
        ...(artifact.text?.trim() ? { text: artifact.text.trim() } : {}),
      })),
  };

  return {
    prompt:
      lines.length === 0
        ? null
        : [
            "[PERSISTED STUDIO RUNTIME STATE]",
            "Use this to continue the same app-building conversation after reopen. Do not restart the project from scratch unless the user explicitly asks.",
            ...lines,
            "[END PERSISTED STUDIO RUNTIME STATE]",
          ].join("\n"),
    runtimeState,
  };
}
