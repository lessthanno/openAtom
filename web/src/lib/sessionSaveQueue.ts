import type { ChatMessage } from "@/lib/types";

export type SessionSaveResult = { historyRevision: number };

export type SessionSaveTransport<Snapshot> = (sessionId: string, snapshot: Snapshot, expectedHistoryRevision: number) => Promise<SessionSaveResult>;

export function createSessionSaveQueue<Snapshot>(transport: SessionSaveTransport<Snapshot>) {
  const tails = new Map<string, Promise<unknown>>();
  const revisions = new Map<string, number>();

  return {
    seedRevision(sessionId: string, historyRevision: number) {
      if (!Number.isInteger(historyRevision) || historyRevision < 0) throw new RangeError("historyRevision must be a non-negative integer");
      revisions.set(sessionId, Math.max(revisions.get(sessionId) ?? 0, historyRevision));
    },

    getRevision(sessionId: string) {
      return revisions.get(sessionId) ?? 0;
    },

    enqueue(sessionId: string, snapshot: Snapshot): Promise<SessionSaveResult> {
      const previous = tails.get(sessionId) ?? Promise.resolve();
      const save = previous
        .catch(() => undefined)
        .then(async () => {
          const expectedHistoryRevision = revisions.get(sessionId) ?? 0;
          const result = await transport(sessionId, snapshot, expectedHistoryRevision);
          if (!Number.isInteger(result.historyRevision) || result.historyRevision < 0) {
            throw new TypeError("Save transport returned an invalid historyRevision");
          }
          if (result.historyRevision <= expectedHistoryRevision) {
            throw new Error("Save transport did not advance historyRevision");
          }
          revisions.set(sessionId, result.historyRevision);
          return result;
        });
      const settled = save.then(
        () => undefined,
        () => undefined
      );
      const tail = settled.finally(() => {
        if (tails.get(sessionId) === tail) tails.delete(sessionId);
      });
      tails.set(sessionId, tail);
      return save;
    },
  };
}

function messageBaseKey(message: ChatMessage): string {
  if (message.problem?.id) return `problem:${message.problem.id}`;
  if (message.turnId && message.role === "assistant") return `turn:${message.turnId}:assistant:${message.agent?.key ?? ""}`;
  if (message.turnId) return `turn:${message.turnId}:${message.role}`;
  return `${message.role}:${message.agent?.key ?? ""}:${message.content}`;
}

function keyedHistory(history: ChatMessage[]): Array<{ key: string; message: ChatMessage }> {
  const occurrences = new Map<string, number>();
  return history.map((message) => {
    const base = messageBaseKey(message);
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    return { key: `${base}#${occurrence}`, message };
  });
}

function mergeByIdentity<T>(remote: T[] | undefined, local: T[] | undefined, identity: (value: T) => string): T[] | undefined {
  if (!remote?.length && !local?.length) return undefined;
  const merged = new Map<string, T>();
  for (const value of remote ?? []) merged.set(identity(value), value);
  for (const value of local ?? []) merged.set(identity(value), value);
  return [...merged.values()];
}

function mergeMessage(remote: ChatMessage, local: ChatMessage): ChatMessage {
  const remoteTerminal = remote.turnStatus === "completed" || remote.turnStatus === "failed" || remote.turnStatus === "cancelled";
  const localTerminal = local.turnStatus === "completed" || local.turnStatus === "failed" || local.turnStatus === "cancelled";
  const terminalAuthority = localTerminal ? local : remoteTerminal ? remote : null;
  const completedAuthority = terminalAuthority?.turnStatus === "completed" && terminalAuthority.contentFinalized === true ? terminalAuthority : null;
  const authoritativeFiles = terminalAuthority && Object.prototype.hasOwnProperty.call(terminalAuthority, "files") ? terminalAuthority.files : undefined;
  return {
    ...remote,
    ...local,
    content: completedAuthority?.content ?? (local.content.length >= remote.content.length ? local.content : remote.content),
    ...(remoteTerminal && !localTerminal ? { turnStatus: remote.turnStatus } : {}),
    ...(terminalAuthority?.contentFinalized === true ? { contentFinalized: true } : {}),
    ...(terminalAuthority?.thinkingDurationMs !== undefined ? { thinkingDurationMs: terminalAuthority.thinkingDurationMs } : {}),
    activityEvents: mergeByIdentity(remote.activityEvents, local.activityEvents, (event) => event.id),
    toolCalls: mergeByIdentity(remote.toolCalls, local.toolCalls, (tool) => tool.id ?? `${tool.name}:${tool.state}`),
    files: authoritativeFiles !== undefined ? authoritativeFiles.map((file) => ({ ...file })) : mergeByIdentity(remote.files, local.files, (file) => file.path),
    problem: local.problem ?? remote.problem,
  };
}

function visibleSpeakersForTurn(history: ChatMessage[], turnId: string): Set<string> {
  const speakers = new Set<string>();
  for (const message of history) {
    if (message.role === "assistant" && message.turnId === turnId && message.agent?.key) speakers.add(message.agent.key);
  }
  return speakers;
}

function compactTurnOwners(history: ChatMessage[]): ChatMessage[] {
  const compacted: ChatMessage[] = [];
  const indexByOwner = new Map<string, number>();
  for (const message of history) {
    if (message.role !== "assistant" || !message.turnId) {
      compacted.push(message);
      continue;
    }
    const agentKey = message.agent?.key ?? "";
    const ownerKey = `${message.turnId}:${agentKey}`;
    const existingIndex = indexByOwner.get(ownerKey);
    if (existingIndex !== undefined) {
      compacted[existingIndex] = mergeMessage(compacted[existingIndex]!, message);
      continue;
    }
    // Legacy turns stored one unlabeled assistant beside the implementation
    // owner. Keep Mike and Alex as separate speakers in the same turn.
    if (agentKey) {
      const unlabeledKey = `${message.turnId}:`;
      const unlabeledIndex = indexByOwner.get(unlabeledKey);
      const speakers = visibleSpeakersForTurn(compacted, message.turnId);
      if (unlabeledIndex !== undefined && speakers.size === 0) {
        compacted[unlabeledIndex] = mergeMessage(compacted[unlabeledIndex]!, message);
        indexByOwner.delete(unlabeledKey);
        indexByOwner.set(ownerKey, unlabeledIndex);
        continue;
      }
    } else {
      const speakers = [...visibleSpeakersForTurn(compacted, message.turnId)];
      if (speakers.length === 1) {
        const labeledIndex = indexByOwner.get(`${message.turnId}:${speakers[0]}`);
        if (labeledIndex !== undefined) {
          compacted[labeledIndex] = mergeMessage(compacted[labeledIndex]!, message);
          continue;
        }
      }
    }
    indexByOwner.set(ownerKey, compacted.length);
    compacted.push(message);
  }
  return compacted;
}

/**
 * Conflict recovery is append/merge-only: a delayed tab may enrich an event,
 * but it may never delete a user turn, SSE activity, terminal result, file, or
 * problem already accepted by the server.
 */
export function mergeStudioSessionHistory(remote: ChatMessage[], local: ChatMessage[]): ChatMessage[] {
  const merged = keyedHistory(compactTurnOwners(remote));
  const indexByKey = new Map(merged.map((entry, index) => [entry.key, index]));
  for (const localEntry of keyedHistory(compactTurnOwners(local))) {
    const remoteIndex = indexByKey.get(localEntry.key);
    if (remoteIndex === undefined) {
      indexByKey.set(localEntry.key, merged.length);
      merged.push(localEntry);
      continue;
    }
    merged[remoteIndex] = {
      key: localEntry.key,
      message: mergeMessage(merged[remoteIndex]!.message, localEntry.message),
    };
  }
  return compactTurnOwners(merged.map((entry) => entry.message));
}

export const STUDIO_SESSION_SAVE_CONFLICT_ATTEMPTS = 8;
export const STUDIO_PERSISTED_TOOL_TEXT_LIMIT = 4_000;
export const STUDIO_PERSISTED_CONTENT_LIMIT = 32_000;

function truncatePersistedText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

function compactPersistedMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const next: Record<string, unknown> = { ...meta };
  if (typeof next.text === "string") next.text = truncatePersistedText(next.text, STUDIO_PERSISTED_TOOL_TEXT_LIMIT);
  if (typeof next.output === "string") next.output = truncatePersistedText(next.output, STUDIO_PERSISTED_TOOL_TEXT_LIMIT);
  if (typeof next.summary === "string") next.summary = truncatePersistedText(next.summary, 500);
  return next;
}

function sealPersistedDuration(message: ChatMessage, nowMs = Date.now()): ChatMessage {
  if (message.role !== "assistant") return message;
  if (typeof message.thinkingDurationMs === "number" && Number.isFinite(message.thinkingDurationMs) && message.thinkingDurationMs >= 0) {
    return message;
  }
  if (message.turnStatus !== "failed" && message.turnStatus !== "completed" && message.turnStatus !== "cancelled") return message;
  if (typeof message.turnStartedAt !== "number" || !Number.isFinite(message.turnStartedAt) || message.turnStartedAt <= 0) return message;
  return { ...message, thinkingDurationMs: Math.max(0, nowMs - message.turnStartedAt) };
}

function compactPersistedActivityEvent(event: NonNullable<ChatMessage["activityEvents"]>[number]): NonNullable<ChatMessage["activityEvents"]>[number] {
  if (event.kind === "text") {
    return { ...event, content: truncatePersistedText(event.content, STUDIO_PERSISTED_TOOL_TEXT_LIMIT) };
  }
  if (event.kind === "tool") {
    const meta = compactPersistedMeta(event.meta);
    return meta ? { ...event, meta } : event;
  }
  return event;
}

function compactPersistedToolCall(tool: NonNullable<ChatMessage["toolCalls"]>[number]): NonNullable<ChatMessage["toolCalls"]>[number] {
  const meta = compactPersistedMeta(tool.meta);
  return meta ? { ...tool, meta } : tool;
}

/** Autosave must keep turn status and duration, not whole Bash HTML dumps. */
export function compactStudioSessionHistory(history: ChatMessage[], nowMs = Date.now()): ChatMessage[] {
  return history.map((message) => {
    const sealed = sealPersistedDuration(message, nowMs);
    return {
      ...sealed,
      content: truncatePersistedText(sealed.content, STUDIO_PERSISTED_CONTENT_LIMIT),
      ...(sealed.activityEvents ? { activityEvents: sealed.activityEvents.map(compactPersistedActivityEvent) } : {}),
      ...(sealed.toolCalls ? { toolCalls: sealed.toolCalls.map(compactPersistedToolCall) } : {}),
    };
  });
}

export function compactStudioRuntimeState<T extends { toolArtifacts?: Array<{ text?: string }> | null }>(state: T | null | undefined): T | null {
  if (!state) return null;
  if (!Array.isArray(state.toolArtifacts)) return state;
  return {
    ...state,
    toolArtifacts: state.toolArtifacts.map((artifact) =>
      typeof artifact.text === "string" ? { ...artifact, text: truncatePersistedText(artifact.text, STUDIO_PERSISTED_TOOL_TEXT_LIMIT) } : artifact
    ),
  };
}

export type ConflictingSessionSaveAttempt =
  { ok: true; historyRevision: number } | { ok: false; conflict: true; actualHistoryRevision?: number } | { ok: false; conflict: false; message: string };

export async function reconcileConflictingSessionSave<T>(args: {
  expectedHistoryRevision: number;
  snapshot: T;
  maxAttempts?: number;
  save: (snapshot: T, expectedHistoryRevision: number) => Promise<ConflictingSessionSaveAttempt>;
  reload: () => Promise<{ historyRevision: number; snapshot: T }>;
  merge: (remote: T, local: T) => T;
  wait?: (ms: number) => Promise<void>;
}): Promise<{ historyRevision: number }> {
  const maxAttempts = Math.max(1, args.maxAttempts ?? STUDIO_SESSION_SAVE_CONFLICT_ATTEMPTS);
  const wait = args.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let expectedHistoryRevision = args.expectedHistoryRevision;
  let snapshot = args.snapshot;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const result = await args.save(snapshot, expectedHistoryRevision);
    if (result.ok) return { historyRevision: result.historyRevision };
    if (!result.conflict) throw new Error(result.message);
    const latest = await args.reload();
    expectedHistoryRevision = Math.max(latest.historyRevision, result.actualHistoryRevision ?? 0, expectedHistoryRevision);
    snapshot = args.merge(latest.snapshot, args.snapshot);
    if (attempt + 1 < maxAttempts) await wait(40 * (attempt + 1));
  }

  throw new Error("Session history conflict could not be reconciled");
}
