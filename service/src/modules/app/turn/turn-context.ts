import type { BuildQuotaReservation } from "@/modules/quota/build-quota.service";
import type { BuildAppDto } from "../dto";
import type { PrismaService } from "@/infra/prisma/prisma.service";
import { type AppRuntimeEnv, type SseSend } from "@/lib/app-runtime";
import { resolveStudioResponseLanguage } from "@/lib/claude-sdk-runner";
import { getSession, incrementTurn, type SessionRecord } from "@/lib/e2b-sessions";
import { getActiveTurn, persistTurnFileDiff, publishEvent } from "@/lib/session-events";
import { type WebBuildEvent } from "@atoms-demo/harness";
import type { Sandbox } from "e2b";
import type { PinoLogger } from "nestjs-pino";
import { randomBytes } from "node:crypto";
import { sanitizeStudioDiagnostic } from "../studio-build-checkpoint-projection";
import type { StudioBuildRuntimeService } from "../studio-build-runtime.service";
import type { StudioGateService } from "../studio-gate.service";
import type { StudioPreviewRuntimeService } from "../studio-preview-runtime.service";
import type { StudioPublishService } from "../studio-publish.service";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS, startStudioSandboxLifetimeKeeper } from "../studio-sandbox-lifetime";
import type { StudioSnapshotService } from "../studio-snapshot.service";
import { shouldPublishStudioTurnLiveEvent } from "../studio-turn-outcome";
import { sanitizeStudioPublicEvent } from "../studio-turn-support";
import { createWebBuildEmitter } from "../web-build-emitter";

export interface TurnServices {
  prisma: PrismaService;
  studioBuildRuntime: StudioBuildRuntimeService;
  runtime: StudioPreviewRuntimeService;
  snapshots: StudioSnapshotService;
  gates: StudioGateService;
  publish: StudioPublishService;
  log: PinoLogger;
  builderAnswerKey: (sessionId: string, requestId: string) => string;
}
export type TurnRequest = {
  /** Server-owned, bound to this one turn. Never read this from a request body. */
  reservation?: BuildQuotaReservation | null;
  runtimeSessionId: string;
  turnId: string;
  session: SessionRecord | null;
  message: string;
  restoreFromSid: string | null;
  env: AppRuntimeEnv;
  userId?: string;
  buildSessionId: string | null;
  planBeforeWorkspace?: boolean;
  planningRetry?: BuildAppDto["planningRetry"];
  history?: Array<{
    role: "user" | "assistant";
    content: string;
  }>;
};
interface TurnResult {
  unsupportedStack?: string;
  requiresSnapshot?: boolean;
  delivered?: boolean;
  source?: import("../studio-source-authority").StudioSourceIdentity;
  error?: string;
  errorCode?: "QUOTA_INSUFFICIENT" | "MODEL_PROVIDER_UNAVAILABLE" | "STUDIO_RUNTIME_INTERRUPTED" | "STUDIO_RUN_FAILED";
  summary?: string;
  files: Array<{ path: string; action: "Added" | "Edited" | "Deleted"; additions: number; deletions: number }>;
}

export async function createTurnContext(params: TurnRequest, services: TurnServices) {
  const { runtimeSessionId, turnId, env, restoreFromSid, userId, buildSessionId, history = [] } = params;

  // Normalize front-end chat history before forwarding to the runner. The
  // runner will rebuild this into Anthropic MessageParam[] (text + image
  // blocks). Here we only enforce two invariants the runner can't fix:
  //   1. Drop the trailing user message if it duplicates the message we're
  //      about to send. runImplAndVerify wraps `message` with diagnostics +
  //      rules and sends it as the *current* user turn — sending the same
  //      raw text twice would feed Claude duplicate input.
  //   2. Drop empty / whitespace-only entries. Front-end leaves behind
  //      placeholder assistant bubbles while a turn is mid-stream; those
  //      arrive here with content="" and Anthropic rejects empty blocks.
  const normalizedHistory = (() => {
    const trimmedMsg = (params.message ?? "").trim();
    const cleaned = (history ?? []).filter((m) => typeof m.content === "string" && m.content.trim().length > 0);
    // Drop a trailing user entry whose content matches the current turn's
    // message — that's the same line we're about to send fresh.
    if (trimmedMsg && cleaned.length > 0 && cleaned[cleaned.length - 1]!.role === "user" && cleaned[cleaned.length - 1]!.content.trim() === trimmedMsg) {
      cleaned.pop();
    }
    return cleaned;
  })();
  const responseLanguage = resolveStudioResponseLanguage(params.message, normalizedHistory);
  const diagnosticId = randomBytes(4).toString("hex");
  const result: TurnResult = { files: [] };
  const current = { session: params.session, turnIncremented: false };

  const recordTurnIncrement = async (target: SessionRecord | null = current.session): Promise<void> => {
    if (!target || current.turnIncremented) return;
    await incrementTurn(target.sessionId, target.sandboxId);
    current.turnIncremented = true;
  };
  const activeTurn = await getActiveTurn(runtimeSessionId);
  const turnStartedAt = activeTurn?.turnId === turnId ? activeTurn.startedAt : Date.now();
  // Shared by the shallow checkpoint copies. Keep the real start for audit,
  // and shift only the UI timer origin by the time spent waiting for input.
  const clock = { waitingMs: 0 };
  const send: SseSend = (data) => {
    const originalError =
      typeof data.error === "string" && data.error.trim()
        ? data.error.trim()
        : data.type === "error" && typeof data.message === "string" && data.message.trim()
          ? data.message.trim()
          : "";
    if (!shouldPublishStudioTurnLiveEvent(data)) {
      services.log.error(
        {
          event: "studio_turn_live_error_suppressed",
          diagnosticId,
          sid: runtimeSessionId,
          turnId,
          error: sanitizeStudioDiagnostic(originalError),
        },
        "ignored live Studio error frame; turn_completed is the terminal"
      );
      return;
    }
    try {
      publishEvent(runtimeSessionId, {
        ...sanitizeStudioPublicEvent(data, responseLanguage),
        turnId,
        turnStartedAt: turnStartedAt + clock.waitingMs,
      });
    } catch (error) {
      services.log.error({ err: error, diagnosticId, sid: runtimeSessionId, turnId }, "failed to publish Studio SSE event");
    }
  };
  const rememberTurnFileDiff = async (
    files: readonly { path: string; action: "Added" | "Edited" | "Deleted"; additions: number; deletions: number }[],
    opts: { final?: boolean } = {}
  ): Promise<boolean> => {
    result.files = files.map((file) => ({ ...file }));
    const persisted = await persistTurnFileDiff(runtimeSessionId, turnId, result.files, opts);
    if (!persisted) {
      services.log.warn({ sid: runtimeSessionId, turnId }, "Studio file projection was superseded before it could be persisted");
    }
    return persisted;
  };
  const emit = createWebBuildEmitter((event: WebBuildEvent) => {
    if (event.type === "agent_done" && event.summary?.trim()) result.summary = event.summary.trim();
    send(event as unknown as Record<string, unknown>);
  });
  // Keep terminal outcome in a mutable object: callbacks below update it,
  // and TypeScript otherwise narrows a captured scalar to its initializer.
  const terminalOutcome: { status: "completed" | "failed" | "cancelled" } = { status: "completed" };
  const lifetimeAbort = new AbortController();
  let lifetimeKeeper: ReturnType<typeof startStudioSandboxLifetimeKeeper> | undefined;
  const bindStudioSandboxLifetime = (candidate: Sandbox) => {
    lifetimeKeeper?.stop();
    void candidate.setTimeout(E2B_MAX_TIMEOUT_MS).catch((error) => {
      services.log.warn({ err: error, sandboxId: candidate.sandboxId, sid: runtimeSessionId, turnId }, "sandbox.setTimeout failed");
    });
    lifetimeKeeper = startStudioSandboxLifetimeKeeper({
      sandbox: candidate,
      signal: lifetimeAbort.signal,
      isOwnerCurrent: async () => {
        const current = await getSession(runtimeSessionId);
        return current?.sandboxId === candidate.sandboxId;
      },
      onFailure: async (cause) => {
        services.log.warn({ err: cause, sid: runtimeSessionId, turnId }, "studio sandbox lifetime renewal failed");
      },
    });
  };
  const stopLifetime = () => {
    lifetimeAbort.abort();
    lifetimeKeeper?.stop();
  };
  return {
    runtimeSessionId,
    turnId,
    env,
    restoreFromSid,
    userId,
    buildSessionId,
    normalizedHistory,
    responseLanguage,
    diagnosticId,
    result,
    current,
    recordTurnIncrement,
    turnStartedAt,
    clock,
    send,
    rememberTurnFileDiff,
    emit,
    terminalOutcome,
    bindStudioSandboxLifetime,
    params,
    services,
    stopLifetime,
  };
}
export type TurnContext = NonNullable<Awaited<ReturnType<typeof createTurnContext>>>;
