import { classifyStudioFailure, type StudioFailureCode, type StudioTurnStage } from "@atoms-demo/harness";

import type { StudioPreviewDisposition } from "./studio-preview-disposition";
import type { StudioSourceIdentity } from "./studio-source-authority";

export type StudioTurnInternalOutcome =
  | {
      kind: "completed";
      stage: "finalization";
      summary: string;
      context: StudioTurnOutcomeContext;
    }
  | {
      kind: "failed";
      stage: StudioTurnStage;
      code: StudioFailureCode;
      cause: unknown;
      summary: string;
      retryable: boolean;
      context: StudioTurnOutcomeContext;
    }
  | {
      kind: "cancelled";
      stage: StudioTurnStage;
      reason: "user" | "superseded" | "shutdown";
      summary: string;
      context: StudioTurnOutcomeContext;
    };

export interface StudioTurnOutcomeContext {
  turnId: string;
  executionId?: string;
  agentId?: string;
  buildSessionId?: string;
  parentReqId?: string;
  diagnosticId: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  source: StudioSourceIdentity;
  runtimeGeneration: number | null;
  lifecycleRevision: number;
  preview: StudioPreviewDisposition;
  llmCalls: Array<{ reqId: string; llmCallId: string; providerGeneration?: string }>;
}

export type StudioTerminalPublicEvent = {
  type: "turn_completed";
  turnId: string;
  terminalStatus: "completed" | "failed" | "cancelled";
  summary: string;
  diagnosticId: string;
  durationMs: number;
  code?: StudioFailureCode;
  retryable?: boolean;
  stage?: StudioTurnStage;
  source: StudioSourceIdentity;
  preview: StudioPreviewDisposition;
  lifecycleRevision: number;
  llmCallIds: string[];
};

export type StudioDurableOutcome = StudioTerminalPublicEvent & {
  settlementRevision: number;
  terminalEventId: string;
};

export interface StudioTurnSettlementPorts {
  persistOutcome(outcome: StudioDurableOutcome): Promise<void>;
  updateSession(outcome: StudioDurableOutcome): Promise<void>;
  incrementTurnOnce(outcome: StudioDurableOutcome): Promise<void>;
  publishTerminal(event: StudioTerminalPublicEvent): Promise<void>;
  releaseResources(outcome: StudioTurnInternalOutcome): Promise<void>;
  logOutcome(outcome: StudioTurnInternalOutcome): void;
  hasSettled?(turnId: string): Promise<boolean>;
}

export function toStudioTerminalPublicEvent(outcome: StudioTurnInternalOutcome): StudioTerminalPublicEvent {
  const { context } = outcome;
  const terminalStatus = outcome.kind === "completed" ? "completed" : outcome.kind === "cancelled" ? "cancelled" : "failed";
  return {
    type: "turn_completed",
    turnId: context.turnId,
    terminalStatus,
    summary: outcome.summary,
    diagnosticId: context.diagnosticId,
    durationMs: context.durationMs,
    ...(outcome.kind === "failed" ? { code: outcome.code, retryable: outcome.retryable, stage: outcome.stage } : {}),
    ...(outcome.kind === "cancelled" ? { stage: outcome.stage } : {}),
    source: context.source,
    preview: context.preview,
    lifecycleRevision: context.lifecycleRevision,
    llmCallIds: context.llmCalls.map((call) => call.llmCallId),
  };
}

export async function settleStudioTurn(outcome: StudioTurnInternalOutcome, ports: StudioTurnSettlementPorts): Promise<void> {
  const turnId = outcome.context.turnId;
  const publicEvent = toStudioTerminalPublicEvent(outcome);
  const durable: StudioDurableOutcome = {
    ...publicEvent,
    settlementRevision: 1,
    terminalEventId: `term_${turnId}`,
  };
  const alreadySettled = await ports.hasSettled?.(turnId);
  if (!alreadySettled) {
    await ports.persistOutcome(durable);
    await ports.updateSession(durable);
    await ports.incrementTurnOnce(durable);
  }
  await ports.publishTerminal(publicEvent);
  if (alreadySettled) return;
  try {
    await ports.releaseResources(outcome);
  } catch {
    ports.logOutcome(outcome);
  }
  ports.logOutcome(outcome);
}

export function classifyFailedTurn(error: string | undefined): { code: StudioFailureCode; retryable: boolean; stage: StudioTurnStage } {
  return classifyStudioFailure(error);
}

/** Live `{ error }` frames are not a Studio terminal. Only `turn_completed` may
 * close a turn. Publish/auth streams are outside this helper. */
export function shouldPublishStudioTurnLiveEvent(event: { type?: unknown; error?: unknown }): boolean {
  if (event.type === "turn_completed") return true;
  return typeof event.error !== "string" || !event.error.trim();
}
