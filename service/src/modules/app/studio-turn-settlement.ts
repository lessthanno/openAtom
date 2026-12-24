export type TurnStage =
  "sandbox-create" | "sandbox-reconnect" | "cancel-check" | "buildgraph-prepare" | "planning" | "implementation" | "verification" | "snapshot" | "fallback";

export type StudioTerminalErrorCode = "QUOTA_INSUFFICIENT" | "MODEL_PROVIDER_UNAVAILABLE" | "STUDIO_RUNTIME_INTERRUPTED" | "STUDIO_RUN_FAILED";

export type StudioTurnFileDiff = {
  path: string;
  action: "Added" | "Edited" | "Deleted";
  additions: number;
  deletions: number;
};

export type TurnOutcome =
  | { status: "completed"; summary?: string; fileDiff?: StudioTurnFileDiff[] }
  | { status: "cancelled"; stage: TurnStage }
  | { status: "failed"; stage: TurnStage; code: StudioTerminalErrorCode; cause: unknown };

export function studioTerminalErrorCode(outcome: TurnOutcome, explicit?: StudioTerminalErrorCode): StudioTerminalErrorCode {
  if (outcome.status !== "failed") return "STUDIO_RUN_FAILED";
  return explicit ?? outcome.code ?? "STUDIO_RUN_FAILED";
}

/** Failed turns must increment exactly once. Cancelled turns never increment. Completed turns increment at their own exits. */
export function shouldIncrementTurnOnSettle(input: { status: TurnOutcome["status"]; hasSession: boolean; alreadyIncremented: boolean }): boolean {
  if (input.alreadyIncremented || !input.hasSession) return false;
  return input.status === "failed";
}

export function causeToTerminalError(cause: unknown): string {
  if (typeof cause === "string" && cause.trim()) return cause.trim();
  if (cause instanceof Error && cause.message.trim()) return cause.message.trim();
  if (cause == null) return "";
  return String(cause);
}
