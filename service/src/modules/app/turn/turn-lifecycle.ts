import { type SessionRecord } from "@/lib/e2b-sessions";
import { isStudioSourceMutationPath } from "./source-mutations";

export function shouldReuseLiveRuntimeForRestoreOnlyTurn(args: {
  message: string;
  requestedSessionId: string | null;
  restoreFromSid: string | null;
  buildSessionId: string | null;
  existingSession: Pick<SessionRecord, "sessionId" | "state" | "buildSessionId"> | null;
}): boolean {
  const session = args.existingSession;
  if (args.message || !session) return false;
  if (session.state === "closing") return false;
  if (args.requestedSessionId && args.requestedSessionId === session.sessionId) return true;
  if (args.restoreFromSid && args.restoreFromSid === session.sessionId) return true;
  if (args.restoreFromSid && args.buildSessionId && args.restoreFromSid === args.buildSessionId) return true;
  if (args.restoreFromSid && session.buildSessionId && args.restoreFromSid === session.buildSessionId) return true;
  return false;
}

export function shouldRequireSavedSnapshotForBuildSessionRestore(args: {
  message: string;
  restoreFromSid: string | null;
  buildSessionId: string | null;
}): boolean {
  return Boolean(!args.message && args.restoreFromSid && args.buildSessionId && args.restoreFromSid === args.buildSessionId);
}

export function resolveBuildTurnRestoreRef(args: {
  explicitRestoreFromSid: string | null;
  buildSessionId: string | null;
  hasExistingRuntime: boolean;
  hasRestorableSnapshot: boolean;
}): string | null {
  if (args.explicitRestoreFromSid) return args.explicitRestoreFromSid;
  if (!args.hasExistingRuntime && args.hasRestorableSnapshot) return args.buildSessionId;
  return null;
}

export function isStudioRuntimeReadyForBuildTurn(session: { state: string } | null | undefined): boolean {
  return session?.state === "active";
}

export function shouldIsolateBuildTurnFromPreviewRuntime(args: { displacedPreview: boolean; sessionState?: string | null }): boolean {
  return args.displacedPreview || args.sessionState === "restoring";
}

export function resolveTurnReconnectRestoreRef(args: {
  restoreFromSid: string | null;
  originSid?: string | null;
  buildSessionId: string | null;
}): string | null {
  return args.restoreFromSid?.trim() || args.originSid?.trim() || args.buildSessionId?.trim() || null;
}

export function activeTurnRequestAction(message: string): "reject-new-message" | "reconnect-active-turn" {
  return message.trim() ? "reject-new-message" : "reconnect-active-turn";
}

export const STUDIO_SETTLED_EXECUTION_STATUSES = ["DELIVERED", "FAILED", "CANCELLED"] as const;

export function isStudioSettledExecutionStatus(status: string | null | undefined): boolean {
  return STUDIO_SETTLED_EXECUTION_STATUSES.includes((status ?? "").toUpperCase() as (typeof STUDIO_SETTLED_EXECUTION_STATUSES)[number]);
}

/** Redis may still hold a turn key after MySQL/SSE already sealed the execution. */

export function shouldReapOverlappingStudioTurn(input: {
  executionStatus?: string | null;
  terminalEventId?: string | null;
  redisLogHasTurnEnd?: boolean;
}): boolean {
  if (input.redisLogHasTurnEnd) return true;
  if (input.terminalEventId?.trim()) return true;
  return isStudioSettledExecutionStatus(input.executionStatus);
}

type RedisHistory = ReadonlyArray<{ data: Record<string, unknown> }> | undefined;
export function redisLogTerminalStatus(events: RedisHistory, turnId: string): "completed" | "failed" | "cancelled" | null {
  if (!events) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const data = events[i]!.data;
    if (typeof data.turnId === "string" && data.turnId && data.turnId !== turnId) continue;
    if (data.__turnEnd !== true && data.type !== "turn_completed") continue;
    if (data.terminalStatus === "cancelled") return "cancelled";
    return data.terminalStatus === "failed" || data.error ? "failed" : "completed";
  }
  return null;
}

export function redisLogHasTurnEnd(events: RedisHistory, turnId: string): boolean {
  return redisLogTerminalStatus(events, turnId) !== null;
}

export function hasStudioTurnSourceWrite(fileDiff: readonly { path: string }[]): boolean {
  return fileDiff.some(({ path }) => isStudioSourceMutationPath(path));
}

// Read-only answers have no snapshot. Implementation needs a verified,
// durably saved draft even when the diff happens to be empty.
export function resolveStudioTerminalStatus(input: {
  status: "failed" | "completed" | "cancelled";
  error?: string;
  requiresSnapshot: boolean;
  delivered: boolean;
}) {
  if (input.status === "cancelled") return "cancelled";
  if (input.status === "failed" || input.error || (input.requiresSnapshot && !input.delivered)) return "failed";
  return "completed";
}

/**
 * A Studio turn is complete only after its editable source has been persisted.
 * Keep this small ordering primitive testable so future UI/event refactors
 * cannot regress to emitting Completed before the recovery snapshot exists.
 */

export async function completeStudioDraftAfterPersistence<T>(args: {
  persist: () => Promise<T>;
  onPersisted: (result: T) => void;
  onCompleted: () => void | Promise<void>;
}): Promise<T> {
  const result = await args.persist();
  await args.onPersisted(result);
  await args.onCompleted();
  return result;
}

export async function guardStudioCompletionFinalization(
  isCancellationRequested: () => Promise<boolean>,
  persistCancelled: () => Promise<boolean>,
  claimFinalization: () => Promise<"claimed" | "cancelled" | "unavailable">
): Promise<boolean> {
  if (await isCancellationRequested()) {
    await persistCancelled();
    return false;
  }
  const disposition = await claimFinalization();
  if (disposition === "claimed") return true;
  if (disposition === "cancelled") await persistCancelled();
  return false;
}
