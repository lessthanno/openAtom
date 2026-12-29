import { StudioSandboxToolCancelledError } from "@/lib/claude-sdk-runner";
import { markSessionStateIfCurrent } from "@/lib/e2b-sessions";
import { endTurn, isTurnCancellationRequested } from "@/lib/session-events";
import { buildStudioFailureSummary, classifyStudioFailure } from "@atoms-demo/harness";
import { sanitizeStudioDiagnostic } from "../studio-build-checkpoint-projection";
import { createPrismaStudioTerminalJournal, isMissingStudioLifecycleTable, persistStudioTerminalEvent } from "../studio-build-event.repository";
import { settleStudioTurn, type StudioTurnInternalOutcome } from "../studio-turn-outcome";
import { shouldIncrementTurnOnSettle } from "../studio-turn-settlement";
import { hasStudioTurnSourceWrite, resolveStudioTerminalStatus } from "../studio-turn-support";
import { studioStopSummary } from "./public-events";
import { type TurnContext } from "./turn-context";

export async function settleTurn(ctx: TurnContext) {
  const { runtimeSessionId, turnId, buildSessionId, responseLanguage, diagnosticId, result, recordTurnIncrement, turnStartedAt, terminalOutcome, services } =
    ctx;
  const { session } = ctx.current;
  let preserveCharge = result.delivered === true;
  // The detached worker generally resolves even on a failed build. Decide here
  // from the authoritative terminal, before the browser can refresh its balance.
  const refundFailure = async () => {
    if (terminalOutcome.status === "failed" && !preserveCharge) await ctx.params?.reservation?.fail();
  };
  try {
    terminalOutcome.status = resolveStudioTerminalStatus({
      status: terminalOutcome.status,
      error: result.error ?? result.errorCode,
      requiresSnapshot: Boolean(result.requiresSnapshot || hasStudioTurnSourceWrite(result.files)),
      delivered: result.delivered === true,
    });
    if (terminalOutcome.status === "failed" && !result.error) result.error = result.errorCode ?? "STUDIO_SNAPSHOT_MISSING";
    if (
      shouldIncrementTurnOnSettle({
        status: terminalOutcome.status,
        hasSession: Boolean(session),
        alreadyIncremented: ctx.current.turnIncremented,
      })
    ) {
      await recordTurnIncrement(session);
    }
    const classifiedFailure = terminalOutcome.status === "failed" ? classifyStudioFailure(result.errorCode ?? result.error) : null;
    const durationMs = Math.max(0, Date.now() - turnStartedAt - (ctx.clock?.waitingMs ?? 0));
    const endedAt = new Date().toISOString();
    const settlementBuildSessionId = buildSessionId ?? session?.buildSessionId ?? null;
    const settlementExecutionId = settlementBuildSessionId ? `studio:${settlementBuildSessionId}:${turnId}` : undefined;
    const outcomeContext = {
      turnId,
      ...(settlementExecutionId ? { executionId: settlementExecutionId } : {}),
      ...(settlementBuildSessionId ? { buildSessionId: settlementBuildSessionId } : {}),
      diagnosticId,
      startedAt: new Date(turnStartedAt).toISOString(),
      endedAt,
      durationMs,
      source: result.source ?? { kind: "none" as const, reason: "missing" as const },
      runtimeGeneration: session?.generation ?? null,
      lifecycleRevision: 0,
      preview: result.source?.kind === "snapshot" ? ("source-live" as const) : ("unavailable" as const),
      llmCalls: [] as Array<{ reqId: string; llmCallId: string }>,
    };
    const internalOutcome: StudioTurnInternalOutcome =
      terminalOutcome.status === "cancelled"
        ? {
            kind: "cancelled",
            stage: "implementation",
            reason: "user",
            summary: result.summary ?? studioStopSummary(ctx.responseLanguage),
            context: outcomeContext,
          }
        : classifiedFailure
          ? {
              kind: "failed",
              stage: result.unsupportedStack ? "planning" : classifiedFailure.stage,
              code: classifiedFailure.code,
              cause: result.error,
              summary: result.unsupportedStack ?? buildStudioFailureSummary(result.error, responseLanguage),
              retryable: !result.unsupportedStack && classifiedFailure.retryable,
              context: outcomeContext,
            }
          : {
              kind: "completed",
              stage: "finalization",
              summary: result.summary ?? "",
              context: outcomeContext,
            };
    if (internalOutcome.kind === "failed") {
      services.log.error(
        {
          event: "studio_turn_outcome",
          diagnosticId,
          turnId,
          sid: runtimeSessionId,
          stage: internalOutcome.stage,
          code: internalOutcome.code,
          retryable: internalOutcome.retryable,
          durationMs,
          error: sanitizeStudioDiagnostic(result.error ?? result.errorCode ?? ""),
        },
        "Studio turn settled with a failed outcome"
      );
    }
    await settleStudioTurn(internalOutcome, {
      persistOutcome: async (durable) => {
        if (!settlementBuildSessionId || !settlementExecutionId) {
          services.log.warn({ turnId, diagnosticId, sid: runtimeSessionId }, "skip Studio terminal persist: no buildSessionId");
          return;
        }
        try {
          await persistStudioTerminalEvent(createPrismaStudioTerminalJournal(services.prisma), {
            executionId: settlementExecutionId,
            buildSessionId: settlementBuildSessionId,
            eventId: durable.terminalEventId,
            type: durable.type,
            payload: {
              turnId: durable.turnId,
              terminalStatus: durable.terminalStatus,
              summary: durable.summary,
              diagnosticId: durable.diagnosticId,
              durationMs: durable.durationMs,
              ...(durable.code ? { code: durable.code, retryable: durable.retryable, stage: durable.stage } : {}),
              source: durable.source,
              preview: durable.preview,
              lifecycleRevision: durable.lifecycleRevision,
              llmCallIds: durable.llmCallIds,
            },
            settlement: {
              terminalStatus: durable.terminalStatus,
              diagnosticId: durable.diagnosticId,
              settlementRevision: durable.settlementRevision,
              ...(durable.code ? { code: durable.code } : {}),
            },
            settlementRevision: durable.settlementRevision,
          });
        } catch (error) {
          if (isMissingStudioLifecycleTable(error)) {
            services.log.warn({ err: error, turnId, diagnosticId, sid: runtimeSessionId }, "Studio terminal journal tables are not applied yet");
            return;
          }
          services.log.error({ err: error, turnId, diagnosticId, sid: runtimeSessionId }, "Studio terminal persist failed; continuing to publish");
        }
      },
      updateSession: async () => undefined,
      incrementTurnOnce: async () => undefined,
      publishTerminal: async (event) => {
        await refundFailure();
        await endTurn(runtimeSessionId, {
          turnId: event.turnId,
          durationMs,
          status: event.terminalStatus,
          ...(event.terminalStatus === "failed" ? { error: result.errorCode ?? "STUDIO_RUN_FAILED" } : {}),
          ...(event.summary ? { summary: event.summary } : {}),
          ...(result.files.length > 0 ? { fileDiff: result.files } : {}),
          diagnosticId: event.diagnosticId,
          ...(event.code ? { code: event.code, retryable: event.retryable, stage: event.stage } : {}),
          source: event.source,
          preview: event.preview,
          lifecycleRevision: event.lifecycleRevision,
          llmCallIds: event.llmCallIds,
        });
      },
      releaseResources: async () => undefined,
      hasSettled: async () => {
        if (!settlementExecutionId) return false;
        try {
          const row = await services.prisma.studioBuildExecution.findUnique({
            where: { executionId: settlementExecutionId },
            select: { terminalEventId: true, settlement: true, status: true },
          });
          // A graph marked COMPLETED still needs a delivery. A persisted
          // delivery or a previous successful terminal wins over a late error.
          const prior = row?.settlement as { terminalStatus?: string } | null;
          if (row?.status === "DELIVERED" || (row?.terminalEventId && prior?.terminalStatus !== "failed")) preserveCharge = true;
          return Boolean(row?.terminalEventId);
        } catch (error) {
          if (isMissingStudioLifecycleTable(error)) return false;
          services.log.warn({ err: error, turnId, sid: runtimeSessionId }, "Studio settlement lookup failed");
          return false;
        }
      },
      logOutcome: (outcome) => {
        if (outcome.kind !== "failed") return;
        services.log.error(
          {
            event: "studio_turn_outcome",
            diagnosticId: outcome.context.diagnosticId,
            turnId: outcome.context.turnId,
            sid: runtimeSessionId,
            stage: outcome.stage,
            code: outcome.code,
          },
          "Studio turn settlement logged"
        );
      },
    });
  } catch (error) {
    await refundFailure();
    services.log.error({ err: error, sid: runtimeSessionId, turnId, diagnosticId }, "failed to persist Studio terminal boundary");
  }
}
export async function handleTurnError(ctx: TurnContext, error: unknown) {
  const { runtimeSessionId, turnId, diagnosticId, result, send, terminalOutcome, services } = ctx;
  const { session } = ctx.current;
  if (error instanceof StudioSandboxToolCancelledError || (await isTurnCancellationRequested(runtimeSessionId, turnId))) {
    terminalOutcome.status = "cancelled";
    result.summary ??= studioStopSummary(ctx.responseLanguage);
    if (session) await markSessionStateIfCurrent(session.sessionId, "active", session.sandboxId).catch(() => false);
    send({
      phase: "cancelled",
      message: ctx.responseLanguage === "Chinese" ? "构建已停止。" : "Build stopped.",
      cancelled: true,
    });
    return;
  }
  services.log.error({ err: error, diagnosticId, sid: runtimeSessionId, turnId }, "unhandled Studio build turn failure");
  result.error = error instanceof Error ? error.message : String(error);
}
