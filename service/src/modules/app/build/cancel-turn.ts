import type { AuthUser } from "@/common/guards/auth.guard";
import { loadAppRuntimeEnv } from "@/lib/app-runtime";
import { endTurn, getActiveTurn, getLog, isTurnCancellationRequested, persistTurnFileDiff, publishEvent, requestTurnCancellation } from "@/lib/session-events";
import { NotFoundException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { redisLogTerminalStatus } from "../studio-turn-support";
import { type AppBuildResources } from "./resources";

export async function cancelTurn(resources: AppBuildResources, id: string, opts: { user?: AuthUser } = {}) {
  const runtime = await resources.refs.resolveRuntimeSessionRef(id, opts.user);
  const session = runtime.session;
  // beginTurn() is durable before the first E2B sandbox has produced a
  // SessionRecord. A BuildSession-owned provisional runtime is therefore a
  // valid cancellation target even while `session` is still null.
  if (!session && !runtime.buildSessionId) {
    throw new NotFoundException({
      sessionId: runtime.sessionId,
      state: "expired",
      error: "Session does not exist or has expired",
    });
  }
  const turn = await getActiveTurn(runtime.sessionId);
  if (!turn) return { ok: true, cancelled: false, reason: "no active turn" };
  if (runtime.buildSessionId) {
    const executionId = `studio:${runtime.buildSessionId}:${turn.turnId}`;
    let durableOutcome: "completed" | "failed" | "cancelled" | null = null;
    try {
      durableOutcome = await resources.studioBuildRuntime.getTerminalOutcome(executionId);
    } catch {
      durableOutcome = null;
    }
    if (durableOutcome) {
      await endTurn(runtime.sessionId, { turnId: turn.turnId, status: durableOutcome });
      return { ok: true, cancelled: false, reaped: true, turnId: turn.turnId };
    }
  }
  try {
    const log = await getLog(runtime.sessionId);
    const status = redisLogTerminalStatus(log?.events, turn.turnId);
    if (status) {
      await endTurn(runtime.sessionId, { turnId: turn.turnId, status });
      return { ok: true, cancelled: false, reaped: true, turnId: turn.turnId };
    }
  } catch {
    // Admission still owns the Redis turn if the log cannot be read.
  }
  let durableCancellation: "cancelled" | "finalization-owned" | "missing" | "unavailable" = "missing";
  if (runtime.buildSessionId) {
    const executionId = `studio:${runtime.buildSessionId}:${turn.turnId}`;
    durableCancellation = await resources.studioBuildRuntime
      .cancel(executionId, runtime.buildSessionId)
      .then(async (result) => {
        if (result.disposition === "cancelled" && result.checkpoint) {
          await persistTurnFileDiff(
            runtime.sessionId,
            turn.turnId,
            result.checkpoint.fileDiff.map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
            { final: true }
          );
        }
        return result.disposition;
      })
      .catch((error) => {
        resources.log.warn({ err: error, sid: runtime.sessionId, turnId: turn.turnId, executionId }, "cancel turn durable terminalization failed");
        return "unavailable" as const;
      });
    if (durableCancellation === "finalization-owned") {
      return { ok: true, cancelled: false, reason: "no active or completed turn", turnId: turn.turnId };
    }
    if (durableCancellation === "unavailable") {
      return { ok: false, cancelled: false, reason: "cancellation status unavailable", turnId: turn.turnId };
    }
  }
  if (await isTurnCancellationRequested(runtime.sessionId, turn.turnId)) {
    return { ok: true, cancelled: true, stopping: true, turnId: turn.turnId };
  }
  // Durable cancellation is the linearization point when an execution
  // exists. A missing execution is the expected provisional startup window,
  // where the distributed turn flag must win before E2B allocation begins.
  await requestTurnCancellation(runtime.sessionId, turn.turnId);
  if (session) {
    const env = loadAppRuntimeEnv(resources.configService);
    try {
      const sandbox = await Sandbox.connect(session.sandboxId, { apiKey: env.E2B_API_KEY });
      await sandbox.commands.run(
        "bash -lc '" +
          'pkill -f "[c]laude -p" 2>/dev/null || true; ' +
          'pkill -f "[r]unner.mjs" 2>/dev/null || true; ' +
          'pkill -f "[h]arness" 2>/dev/null || true; ' +
          'pkill -f "[x]agent-studio-tool-" 2>/dev/null || true; ' +
          'pkill -f "[x]agent-studio-legacy-" 2>/dev/null || true; ' +
          "'",
        { cwd: session.workDir, timeoutMs: 10_000, requestTimeoutMs: 15_000 }
      );
    } catch (err) {
      resources.log.warn({ err, sid: runtime.sessionId }, "cancel turn process kill failed");
    }
  }
  publishEvent(runtime.sessionId, {
    phase: "cancelling",
    message: "Stopping build...",
    cancelling: true,
    turnId: turn.turnId,
  });
  return { ok: true, cancelled: true, stopping: true, turnId: turn.turnId };
}
