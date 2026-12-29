import type { AuthUser } from "@/common/guards/auth.guard";
import { loadAppRuntimeEnv } from "@/lib/app-runtime";
import { expireSession, getSession } from "@/lib/e2b-sessions";
import { getCurrentEventSeq, getLog, isTerminalEvent, shouldSkipHistoricalReplayEvent, subscribe } from "@/lib/session-events";
import { Sandbox } from "e2b";
import { Readable } from "node:stream";
import { verifyStudioPreviewReadiness, type StudioPreviewReadiness } from "../studio-preview-readiness";
import { shouldRejectStudioDefaultScaffold } from "../studio-preview-status";
import { isConfirmedSandboxLoss, isStudioSandboxLifecycleError } from "../studio-sandbox-recovery";
import { shouldExpireSessionOnStreamProbe, studioRuntimeOwnerFromSession } from "../studio-stream-probe";
import { sseHeaders } from "../studio-turn-support";
import { type AppBuildResources } from "./resources";

/**
 * Open a persistent SSE subscription for a session. Events with id > fromId
 * are replayed first (catch-up after refresh / multi-tab), then live events
 * flow as the turn progresses.
 */
export function openStream(
  resources: AppBuildResources,
  sessionId: string,
  fromId: number,
  opts: { user?: AuthUser; userId?: string } = {}
): { stream: Readable; headers: Record<string, string> } {
  const out = new Readable({ read() {} });
  let streamClosed = false;
  const heartbeat = setInterval(() => {
    try {
      // SSE comment frame keeps intermediaries from closing the connection
      // during long "Waiting for model response..." gaps.
      out.push(`: keepalive ${Date.now()}\n\n`);
    } catch {
      /* stream already closed */
    }
  }, 10_000);

  const endStream = () => {
    if (streamClosed) return;
    streamClosed = true;
    clearInterval(heartbeat);
    out.push(`data: [DONE]\n\n`);
    out.push(null);
  };

  const writeSyntheticTerminal = (code: "SESSION_EXPIRED" | "STALE_RUNTIME" | "RUNTIME_CLOSED" | "OWNER_LOST", message: string, restorable: boolean) => {
    out.push(
      `data: ${JSON.stringify({
        terminal: true,
        code,
        message,
        restorable,
        // Compatibility for already-open frontend builds.
        error: code === "SESSION_EXPIRED" || code === "STALE_RUNTIME" ? "session not found" : message,
      })}\n\n`
    );
    endStream();
  };

  const writeEvent = (ev: { id: number; data: Record<string, unknown> }, options: { closeOnTurnBoundary?: boolean } = {}) => {
    if (streamClosed) return;
    const closeOnTurnBoundary = options.closeOnTurnBoundary !== false;
    if (isTerminalEvent(ev)) {
      out.push(`id: ${ev.id}\ndata: ${JSON.stringify(ev.data)}\n\n`);
      if (closeOnTurnBoundary) endStream();
      return;
    }
    if ((ev.data as { __turnEnd?: boolean }).__turnEnd) {
      const {
        __turnEnd: _internalTurnEnd,
        sessionTerminalFollows: _internalSessionTerminalFollows,
        ...publicData
      } = ev.data as Record<string, unknown> & {
        __turnEnd?: boolean;
        sessionTerminalFollows?: boolean;
      };
      out.push(`id: ${ev.id}\ndata: ${JSON.stringify(publicData)}\n\n`);
      if (closeOnTurnBoundary) endStream();
      return;
    }
    out.push(`id: ${ev.id}\ndata: ${JSON.stringify(ev.data)}\n\n`);
  };

  const writeEventForActiveTurn = (ev: { id: number; data: Record<string, unknown> }, activeTurnId: string | null) => {
    const eventTurnId = typeof ev.data.turnId === "string" ? ev.data.turnId : null;
    const historicalTurnCompletion = activeTurnId !== null && eventTurnId !== null && eventTurnId !== activeTurnId && ev.data.type === "turn_completed";
    const sessionTerminalFollows = ev.data.type === "turn_completed" && ev.data.sessionTerminalFollows === true;
    writeEvent(ev, { closeOnTurnBoundary: !historicalTurnCompletion && !sessionTerminalFollows });
  };

  let unsub: (() => void) | null = null;
  void (async () => {
    const actor = opts.user ?? (opts.userId ? { id: opts.userId } : undefined);
    const runtime = await resources.refs.resolveRuntimeSessionRef(sessionId, actor);
    const runtimeSessionId = runtime.sessionId;
    let sess = runtime.session ?? (await getSession(runtimeSessionId));
    let log = await getLog(runtimeSessionId);
    if (!sess && !log) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      sess = await getSession(runtimeSessionId);
      log = await getLog(runtimeSessionId);
    }
    if (!sess && !log) {
      writeSyntheticTerminal(fromId > 0 ? "STALE_RUNTIME" : "SESSION_EXPIRED", "Runtime session expired; restore from the latest snapshot.", true);
      return;
    }

    // With no sandbox yet only the verified project's pending turn can be replayed.
    if (sess || !runtime.buildSessionId || !log?.currentTurn?.active) {
      try {
        await resources.refs.assertRuntimeOwner(actor, runtimeSessionId, sess);
      } catch {
        writeSyntheticTerminal("OWNER_LOST", "You do not have access to this runtime session.", false);
        return;
      }
    }

    if (log?.terminalEvent) {
      // A forced E2B close persists the task-level completion immediately
      // before the Preview/session terminal. Replay that authoritative
      // summary/files first; only the final session terminal closes SSE.
      for (const event of log.events) {
        if (event.id <= fromId || event.id === log.terminalEvent.id) continue;
        writeEvent(event, { closeOnTurnBoundary: false });
      }
      writeEvent(log.terminalEvent);
      return;
    }

    // Event history, active-turn identity, and this sequence are one Redis
    // Lua snapshot. Subscribing from a later standalone sequence read could
    // skip a terminal written between XRANGE and GET.
    const currentSeq = log?.currentSeq ?? (await getCurrentEventSeq(runtimeSessionId));
    const replayFromId = sess && fromId > currentSeq ? currentSeq : fromId;
    if (!sess && !log?.currentTurn?.active && fromId > currentSeq) {
      writeSyntheticTerminal("STALE_RUNTIME", "Runtime event cursor is stale; restore from the latest snapshot.", true);
      return;
    }

    out.push(
      `data: ${JSON.stringify({
        type: "stream_opened",
        sessionId: runtimeSessionId,
        buildSessionId: runtime.buildSessionId,
        requestedRef: runtime.requestedRef,
        fromId,
        replayFromId,
        currentSeq,
        active: log?.currentTurn?.active === true,
        activeTurnId: log?.currentTurn?.turnId,
        activeTurnStartedAt: log?.currentTurn?.workStartedAt ?? log?.currentTurn?.startedAt,
      })}\n\n`
    );

    // If a turn is still active when the client (re-)connects, emit a synthetic
    // "turn_active" frame BEFORE replaying history so the frontend can lock the
    // Composer immediately (otherwise loading=false and the user can double-send).
    if (log?.currentTurn?.active) {
      out.push(`data: ${JSON.stringify({ type: "turn_active", turnId: log.currentTurn.turnId, turnStartedAt: log.currentTurn.workStartedAt ?? log.currentTurn.startedAt })}\n\n`);
    }

    if (sess) {
      if (sess.state === "expired" || sess.state === "closing") {
        writeSyntheticTerminal(
          sess.state === "expired" ? "SESSION_EXPIRED" : "RUNTIME_CLOSED",
          sess.state === "expired"
            ? "Runtime session expired; restore from the latest snapshot."
            : "Runtime session was closed; restore from the latest snapshot.",
          true
        );
        return;
      }
      let previewReadiness: StudioPreviewReadiness | null = null;
      try {
        const env = loadAppRuntimeEnv(resources.configService);
        const sandbox = await Sandbox.connect(sess.sandboxId, {
          apiKey: env.E2B_API_KEY,
        });
        const previewPausedForDeploy = await resources.runtime.restorePreviewIfDeployIdle(sess, sandbox);
        if (previewPausedForDeploy) {
          out.push(
            `data: ${JSON.stringify({
              phase: "deploying",
              message: "Publish is running; preview is paused during production build.",
            })}\n\n`
          );
          endStream();
          return;
        }
        previewReadiness = await verifyStudioPreviewReadiness(sandbox, {
          rejectDefaultScaffold: shouldRejectStudioDefaultScaffold({
            activeTurn: true,
            turnCount: sess.turnCount,
            hasPersistedBuild: false,
          }),
          portAttempts: 1,
        });
      } catch (error) {
        resources.log.warn(
          {
            sid: runtimeSessionId,
            sandboxId: sess.sandboxId,
            err: error instanceof Error ? error.message : String(error),
          },
          isStudioSandboxLifecycleError(error) ? "runtime session record exists but sandbox is not reachable" : "runtime Preview readiness probe failed"
        );
        if (isConfirmedSandboxLoss(error)) {
          if (
            !shouldExpireSessionOnStreamProbe({
              sandboxUnreachable: true,
              activeTurn: log?.currentTurn?.active === true,
              owner: studioRuntimeOwnerFromSession(sess),
              observedGeneration: sess.generation,
            })
          ) {
            resources.log.warn(
              {
                sid: runtimeSessionId,
                sandboxId: sess.sandboxId,
                turnId: log?.currentTurn?.turnId,
              },
              "sandbox unreachable during active turn; skipping expireSession"
            );
          } else {
            const expired = await expireSession(runtimeSessionId, sess.sandboxId, "Runtime sandbox is no longer reachable; restore from the latest snapshot.");
            if (expired.expired) {
              expired.events.forEach((event, index) => {
                writeEvent(event, { closeOnTurnBoundary: index === expired.events.length - 1 });
              });
              return;
            }
            // The probe raced with a replacement runtime. End this stale
            // response without manufacturing a failure for the new sandbox;
            // the client reconnects through the authoritative status route.
            endStream();
            return;
          }
        }
      }
      if (previewReadiness?.status === "ready") {
        out.push(
          `data: ${JSON.stringify({
            phase: "session-ready",
            sessionId: sess.sessionId,
            previewUrl: sess.previewUrl,
            turn: sess.turnCount,
            message: "Preview reconnected.",
          })}\n\n`
        );
      } else {
        out.push(
          `data: ${JSON.stringify({
            phase: "preview-not-ready",
            sessionId: sess.sessionId,
            turn: sess.turnCount,
            reason: previewReadiness?.status ?? "probe-failed",
            ...(previewReadiness && "httpStatus" in previewReadiness ? { httpStatus: previewReadiness.httpStatus } : {}),
            message: "Preview is not ready yet.",
          })}\n\n`
        );
      }
    } else if (log && !log.currentTurn?.active) {
      writeSyntheticTerminal("SESSION_EXPIRED", "Runtime session expired; restore from the latest snapshot.", true);
      return;
    }

    for (const ev of log?.events ?? []) {
      if (ev.id <= replayFromId) continue;
      const eventTurnId = typeof ev.data.turnId === "string" ? ev.data.turnId : null;
      const activeTurnId = log?.currentTurn?.turnId ?? null;
      const historicalTurnCompletion = activeTurnId !== null && eventTurnId !== null && eventTurnId !== activeTurnId && ev.data.type === "turn_completed";
      if (historicalTurnCompletion) {
        // A completed older turn may have been persisted after the browser's
        // last saved chat snapshot. Replay its authoritative summary/files,
        // but keep following the newer active turn. Only that current turn's
        // boundary is allowed to close this SSE response.
        writeEventForActiveTurn(ev, activeTurnId);
        continue;
      }
      if (shouldSkipHistoricalReplayEvent(ev, currentSeq, log?.currentTurn?.turnId)) {
        continue;
      }
      writeEvent(ev);
      if (streamClosed) return;
    }

    const followedTurnId = log?.currentTurn?.turnId ?? null;
    const followedLifecycleId = sess?.sandboxId ?? null;
    unsub = subscribe(
      runtimeSessionId,
      currentSeq,
      {
        send: (event) => writeEventForActiveTurn(event, followedTurnId),
        end: () => {
          clearInterval(heartbeat);
          try {
            out.push(null);
          } catch {}
        },
      },
      { followedTurnId, followedLifecycleId }
    );
  })().catch((error) => {
    if (streamClosed) return;
    clearInterval(heartbeat);
    out.push(`data: ${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n\n`);
    out.push(`data: [DONE]\n\n`);
    out.push(null);
  });

  // Stop pushing once consumer disconnects (HTTP close).
  out.on("close", () => {
    clearInterval(heartbeat);
    unsub?.();
  });
  return { stream: out, headers: sseHeaders() };
}
