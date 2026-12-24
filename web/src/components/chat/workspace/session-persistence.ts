import { deletedProjects } from "@/lib/studioProjectDeletion";
import { apiFetch } from "@/lib/apiUrl";
import { normalizeRuntimeState, type RuntimeMessageSnap, type RuntimeToolArtifact, type StudioRuntimeState } from "@/lib/studioRuntimeState";
import {
  compactStudioRuntimeState,
  compactStudioSessionHistory,
  createSessionSaveQueue,
  mergeStudioSessionHistory,
  reconcileConflictingSessionSave,
  STUDIO_PERSISTED_TOOL_TEXT_LIMIT,
} from "@/lib/sessionSaveQueue";
import { type ChatMsg, type BuiltAgent, fetchWebStudioSession } from "./session-data";
import { toErrorString } from "./studio-errors";
import { normalizeHistory } from "./session-history";

export interface SessionSnapshot {
  history: ChatMsg[];
  builtAgent: BuiltAgent | null;
  buildType: "agent" | "app";
  runtimeSid?: string | null;
  runtimeState?: StudioRuntimeState | null;
}

function deriveRuntimeMessages(history: ChatMsg[]): RuntimeMessageSnap[] {
  return history.slice(-20).map((message) => ({
    role: message.role,
    content: message.content.slice(-2000),
    ...(message.agent?.key ? { agentKey: message.agent.key } : {}),
    ...(message.agent?.name ? { agentName: message.agent.name } : {}),
  }));
}

function deriveRuntimeToolArtifacts(history: ChatMsg[]): RuntimeToolArtifact[] {
  return history
    .flatMap((message) =>
      (message.toolCalls ?? []).map((tool) => ({
        agentKey: message.agent?.key ?? "impl",
        toolName: tool.name,
        state: tool.state,
        ...(typeof tool.id === "string" ? { id: tool.id } : {}),
        ...(typeof tool.meta?.summary === "string" ? { summary: tool.meta.summary } : {}),
        ...(typeof tool.meta?.text === "string" ? { text: tool.meta.text.slice(0, STUDIO_PERSISTED_TOOL_TEXT_LIMIT) } : {}),
      }))
    )
    .slice(-30);
}

function deriveRuntimeSummary(history: ChatMsg[], builtAgent: BuiltAgent | null, state: StudioRuntimeState): string | null {
  const firstUser = history.find((message) => message.role === "user")?.content?.trim();
  const lastUser = [...history]
    .reverse()
    .find((message) => message.role === "user")
    ?.content?.trim();
  const parts = [
    firstUser ? `Original ask: ${firstUser.slice(0, 180)}` : "",
    builtAgent?.name ? `Current agent: ${builtAgent.name}` : "",
    state.activePersona?.name ? `Active persona: ${state.activePersona.name}${state.activePersona.mission ? ` (${state.activePersona.mission})` : ""}` : "",
    state.pendingQuestion?.questions?.[0]?.q ? `Pending question: ${state.pendingQuestion.questions[0].q}` : "",
    lastUser && lastUser !== firstUser ? `Latest user turn: ${lastUser.slice(0, 180)}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" | ") : null;
}

export function buildPersistedRuntimeState(state: StudioRuntimeState, history: ChatMsg[], builtAgent: BuiltAgent | null): StudioRuntimeState {
  const lastUserMessage =
    [...history]
      .reverse()
      .find((message) => message.role === "user")
      ?.content?.trim() ?? null;
  return {
    ...state,
    contextWindow: {
      ...(state.contextWindow ?? {}),
      lastUserMessage,
      builtAgentName: builtAgent?.name ?? null,
    },
    messages: deriveRuntimeMessages(history),
    summary: deriveRuntimeSummary(history, builtAgent, state),
    toolArtifacts: deriveRuntimeToolArtifacts(history),
  };
}

export function genSid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  return Math.random().toString(36).slice(2, 14);
}

async function putSessionSnapshot(sid: string, snapshot: SessionSnapshot, expectedHistoryRevision: number): Promise<{ historyRevision: number }> {
  const put = (nextSnapshot: SessionSnapshot, revision: number) =>
    apiFetch(`/api/session/${encodeURIComponent(sid)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        buildType: nextSnapshot.buildType,
        runtimeSessionId: nextSnapshot.runtimeSid ?? null,
        history: compactStudioSessionHistory(nextSnapshot.history),
        historyRevision: revision,
        builtAgent: nextSnapshot.builtAgent,
        runtimeState: compactStudioRuntimeState(nextSnapshot.runtimeState) ?? null,
      }),
    });

  return reconcileConflictingSessionSave({
    expectedHistoryRevision,
    snapshot,
    save: async (nextSnapshot, revision) => {
      if (deletedProjects.has(sid)) throw new Error("Discarded save for deleted project");
      const response = await put(nextSnapshot, revision);
      const payload = (await response.json().catch(() => ({}))) as {
        session?: { historyRevision?: number };
        message?: string;
        error?: unknown;
      };
      if (response.ok) {
        const historyRevision = payload.session?.historyRevision;
        if (!Number.isInteger(historyRevision) || Number(historyRevision) < 0) {
          return { ok: false, conflict: false, message: "Session save response omitted historyRevision" };
        }
        return { ok: true, historyRevision: Number(historyRevision) };
      }
      if (response.status === 409) {
        const details =
          payload.error && typeof payload.error === "object" ? (payload.error as { details?: { actualHistoryRevision?: unknown } }).details : undefined;
        const actualHistoryRevision = Number(details?.actualHistoryRevision);
        return {
          ok: false,
          conflict: true,
          ...(Number.isInteger(actualHistoryRevision) && actualHistoryRevision >= 0 ? { actualHistoryRevision } : {}),
        };
      }
      return { ok: false, conflict: false, message: toErrorString(payload.error ?? payload.message, `Session save failed (${response.status})`) };
    },
    reload: async () => {
      const latest = await fetchWebStudioSession(sid);
      if (latest.kind !== "ok") throw new Error("Session history conflict could not be reconciled");
      return {
        historyRevision: latest.snapshot.historyRevision ?? 0,
        snapshot: {
          ...snapshot,
          history: normalizeHistory(latest.snapshot.history),
          builtAgent: latest.snapshot.builtAgent ?? snapshot.builtAgent,
          runtimeSid: latest.snapshot.runtimeSessionId ?? snapshot.runtimeSid,
          runtimeState: normalizeRuntimeState(latest.snapshot.runtimeState) ?? snapshot.runtimeState,
        },
      };
    },
    merge: (remote, local) => ({
      ...local,
      history: mergeStudioSessionHistory(normalizeHistory(remote.history), local.history),
      builtAgent: local.builtAgent ?? remote.builtAgent,
      runtimeSid: local.runtimeSid ?? remote.runtimeSid,
      runtimeState: local.runtimeState ?? remote.runtimeState,
    }),
  });
}

const remoteSessionSaveQueue = createSessionSaveQueue<SessionSnapshot>(putSessionSnapshot);

const remoteSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

const remoteSavePending = new Map<string, SessionSnapshot>();

export function discardSessionSaves(sid: string): void {
  deletedProjects.add(sid);
  clearTimeout(remoteSaveTimers.get(sid));
  remoteSaveTimers.delete(sid);
  remoteSavePending.delete(sid);
}

export function seedSessionHistoryRevision(sid: string, historyRevision: number | undefined): void {
  deletedProjects.delete(sid);
  remoteSessionSaveQueue.seedRevision(sid, Number.isInteger(historyRevision) && Number(historyRevision) >= 0 ? Number(historyRevision) : 0);
}

export function saveSessionRemoteDebounced(sid: string, snapshot: SessionSnapshot, delay = 10_000): void {
  if (deletedProjects.has(sid)) return;
  remoteSavePending.set(sid, snapshot);
  const timer = remoteSaveTimers.get(sid);
  if (timer) clearTimeout(timer);
  remoteSaveTimers.set(
    sid,
    setTimeout(() => {
      remoteSaveTimers.delete(sid);
      void flushSessionRemote(sid);
    }, delay)
  );
}

export async function flushSessionRemote(sid?: string): Promise<void> {
  const sessionIds = sid ? [sid] : [...remoteSavePending.keys()];
  await Promise.all(
    sessionIds.map(async (sessionId) => {
      const timer = remoteSaveTimers.get(sessionId);
      if (timer) clearTimeout(timer);
      remoteSaveTimers.delete(sessionId);
      const snapshot = remoteSavePending.get(sessionId);
      remoteSavePending.delete(sessionId);
      if (!snapshot || deletedProjects.has(sessionId)) return;
      try {
        await remoteSessionSaveQueue.enqueue(sessionId, snapshot);
      } catch (error) {
        if (!deletedProjects.has(sessionId) && process.env.NODE_ENV !== "production") console.warn("[studio] failed to persist session", { sid: sessionId, error });
      }
    })
  );
}
