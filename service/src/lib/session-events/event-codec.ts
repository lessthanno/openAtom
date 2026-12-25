import { randomBytes } from "node:crypto";

export interface TurnEvent {
  /** Monotonically increasing per session, starting at 1. */
  id: number;
  /** Arbitrary JSON payload — phase, toolUse, agent_*, error, etc. */
  data: Record<string, unknown>;
}

export type TerminalEventCode = "SESSION_EXPIRED" | "STALE_RUNTIME" | "RUNTIME_CLOSED" | "OWNER_LOST";

export interface TerminalEventPayload extends Record<string, unknown> {
  terminal: true;
  code: TerminalEventCode;
  message: string;
  restorable: boolean;
}

export interface TurnInfo {
  turnId: string;
  /** E2B commands.run pid for the currently-running runner.mjs process.
   *  Needed so `POST /respond` can `sandbox.commands.sendStdin(pid, answer)`. */
  pid?: number;
  /** true while the turn producer is still writing events; false once [DONE]. */
  active: boolean;
  /** Set if the turn exited with an error — terminal failure. */
  error?: string;
  startedAt: number;
  workStartedAt?: number;
  endedAt?: number;
  ownerInstanceId?: string;
  heartbeatAt?: number;
}

export interface TurnStatusEnvelope {
  activeTurn: boolean;
  activeTurnId: string | null;
  activeTurnStartedAt: number | null;
  cancelling: boolean;
  cancellingTurnId: string | null;
}

export interface ForcedTerminalScope {
  /** Stable identity of the E2B runtime generation (currently sandboxId). */
  lifecycleId: string;
  /** Redis hash that owns lifecycleId in its sandboxId field. */
  lifecycleKey: string;
}

export interface SubscriberHandle {
  /** Called for every new event AND for replay events during catch-up. */
  send: (ev: TurnEvent) => void;
  /** Called exactly once when the turn ends or the session is destroyed. */
  end: () => void;
  /** Frozen turn identity followed by this SSE response. */
  followedTurnId?: string | null;
  /** Frozen E2B generation followed by this SSE response. */
  followedLifecycleId?: string | null;
}

export interface EventLog {
  sessionId: string;
  events: TurnEvent[];
  /** Sequence captured atomically with events and currentTurn. */
  currentSeq: number;
  terminalEvent: TurnEvent | null;
  currentTurn: TurnInfo | null;
  /** Completed historical turns for this session (kept for replay after refresh). */
  pastTurns: TurnInfo[];
  /** Ring buffer cap — oldest events discarded once exceeded. */
  maxEvents: number;
}

export const DEFAULT_MAX_EVENTS = 5000;

export const TURN_TTL_SECONDS = 2 * 60 * 60;

export const EVENT_LOG_TTL_SECONDS = TURN_TTL_SECONDS;

export const TERMINAL_LOG_TTL_SECONDS = 5 * 60;

export const HEARTBEAT_INTERVAL_MS = 5_000;

export const HEARTBEAT_STALE_MS = 30_000;

export const TERMINAL_WRITE_ATTEMPTS = 3;

export const OWNER_INSTANCE_ID = `${process.pid}-${randomBytes(4).toString("hex")}`;

export const EMPTY_FILE_DIFF_SENTINEL = "__atomsEmptyFileDiff";

export function streamKey(sessionId: string): string {
  return `atoms:session:${sessionId}:events`;
}

export function seqKey(sessionId: string): string {
  return `atoms:session:${sessionId}:seq`;
}

export function channelKey(sessionId: string): string {
  return `atoms:session:${sessionId}:pub`;
}

export function sessionTurnKey(sessionId: string): string {
  return `atoms:session:${sessionId}:turn`;
}

export function turnKey(sessionId: string): string {
  return sessionTurnKey(sessionId);
}

export function turnCancellationKey(sessionId: string, turnId: string): string {
  return `atoms:session:${sessionId}:turn-cancel:${turnId}`;
}

export function reapKey(sessionId: string): string {
  return `atoms:session:${sessionId}:reap`;
}

export function turnProjectionKey(sessionId: string): string {
  return `atoms:session:${sessionId}:turn-projection`;
}

export function forcedTerminalKey(sessionId: string, lifecycleId: string, expectedTurnId: string): string {
  return `atoms:session:${sessionId}:forced-terminal:${encodeURIComponent(lifecycleId)}:${expectedTurnId || "none"}`;
}

export function parseTurn(raw: string | null): TurnInfo | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as TurnInfo;
    return parsed.active ? parsed : null;
  } catch {
    return null;
  }
}

export function serializeTurn(turn: TurnInfo): string {
  return JSON.stringify(turn);
}

export function encodeEventDataForRedis(data: Record<string, unknown>): Record<string, unknown> {
  const encoded = { ...data };
  if (Array.isArray(data.fileDiff) && data.fileDiff.length === 0) {
    encoded.fileDiff = { [EMPTY_FILE_DIFF_SENTINEL]: true };
  }
  if (data.checkpoint && typeof data.checkpoint === "object" && !Array.isArray(data.checkpoint)) {
    const checkpoint = data.checkpoint as Record<string, unknown>;
    if (Array.isArray(checkpoint.fileDiff) && checkpoint.fileDiff.length === 0) {
      encoded.checkpoint = { ...checkpoint, fileDiff: { [EMPTY_FILE_DIFF_SENTINEL]: true } };
    }
  }
  return encoded;
}

export function decodeEventDataFromRedis(data: Record<string, unknown>): Record<string, unknown> {
  const decoded = { ...data };
  if (
    data.fileDiff &&
    typeof data.fileDiff === "object" &&
    !Array.isArray(data.fileDiff) &&
    (data.fileDiff as Record<string, unknown>)[EMPTY_FILE_DIFF_SENTINEL] === true
  ) {
    decoded.fileDiff = [];
  }
  if (data.checkpoint && typeof data.checkpoint === "object" && !Array.isArray(data.checkpoint)) {
    const checkpoint = data.checkpoint as Record<string, unknown>;
    if (
      checkpoint.fileDiff &&
      typeof checkpoint.fileDiff === "object" &&
      !Array.isArray(checkpoint.fileDiff) &&
      (checkpoint.fileDiff as Record<string, unknown>)[EMPTY_FILE_DIFF_SENTINEL] === true
    ) {
      decoded.checkpoint = { ...checkpoint, fileDiff: [] };
    }
  }
  return decoded;
}

export function decodeStreamEntry(entry: [string, string[]]): TurnEvent | null {
  const [, fields] = entry;
  const idIndex = fields.indexOf("id");
  const dataIndex = fields.indexOf("data");
  if (idIndex < 0 || dataIndex < 0) return null;
  const id = Number(fields[idIndex + 1]);
  if (!Number.isFinite(id)) return null;
  try {
    return { id, data: decodeEventDataFromRedis(JSON.parse(fields[dataIndex + 1] ?? "{}") as Record<string, unknown>) };
  } catch {
    return null;
  }
}

function isTerminalPayload(data: Record<string, unknown>): data is TerminalEventPayload {
  return data.terminal === true && typeof data.code === "string" && typeof data.message === "string" && typeof data.restorable === "boolean";
}

export function isTerminalEvent(ev: TurnEvent): boolean {
  return isTerminalPayload(ev.data);
}

export function shouldSkipHistoricalReplayEvent(event: TurnEvent, currentSeq: number, activeTurnId?: string | null): boolean {
  const eventTurnId = typeof event.data.turnId === "string" ? event.data.turnId : null;
  // New turns stamp turnId on every build frame. A persisted frame without
  // identity cannot be assigned safely while another turn is active; replaying
  // it would attach old files or tools to the new assistant message.
  if (activeTurnId && !eventTurnId && event.id <= currentSeq) return true;

  const isTurnBoundary = (event.data as { __turnEnd?: boolean }).__turnEnd || isTerminalEvent(event);
  if (!isTurnBoundary) return false;
  if (!activeTurnId) return event.id < currentSeq;

  if (eventTurnId) return eventTurnId !== activeTurnId;

  // Legacy boundaries written before turn fencing have no turnId. A boundary
  // already present in the replay snapshot belongs to the superseded turn;
  // one published after the snapshot is a new session-level terminal and must
  // still reach the subscriber.
  return event.id <= currentSeq;
}

export function getCurrentTerminalEvent(events: TurnEvent[]): TurnEvent | null {
  const latest = events.at(-1);
  return latest && isTerminalEvent(latest) ? latest : null;
}

/** Mark turn finished. Emits a terminal sentinel to all subscribers. A stale
 * producer may only close its own turn; it can never delete a newer turn. */

export type TurnTerminalStatus = "completed" | "failed" | "cancelled";

export type TurnFileDiff = {
  path: string;
  action: "Added" | "Edited" | "Deleted";
  additions: number;
  deletions: number;
};

export class TurnInProgressError extends Error {
  readonly code = "TURN_IN_PROGRESS";
}

export class TerminalizationFencedError extends Error {
  readonly code = "TERMINALIZATION_FENCED";
}
