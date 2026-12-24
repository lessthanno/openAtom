import { endTurn, getLog } from "@/lib/session-events";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { isMissingStudioLifecycleTable } from "../studio-build-event.repository";
import { redisLogTerminalStatus, shouldReapOverlappingStudioTurn } from "../studio-turn-support";
import { type AppBuildResources } from "./resources";

export async function prepareBuildSessionBeforeTurn(
  resources: AppBuildResources,
  args: {
    userId: string;
    buildSessionId: string | null;
    createIfMissing: boolean;
  }
): Promise<{ buildSessionId: string; exists: boolean; create: boolean } | null> {
  if (!args.buildSessionId) return null;

  const existing = await resources.prisma.buildSession.findUnique({
    where: { id: args.buildSessionId },
    select: { userId: true },
  });
  if (existing) {
    if (existing.userId !== args.userId) resources.refs.runtimeForbidden();
    return { buildSessionId: args.buildSessionId, exists: true, create: false };
  }

  throw new BadRequestException({
    code: args.createIfMissing ? "SESSION_NOT_PRECREATED" : "SESSION_NOT_FOUND",
    message: "Create an app session before starting the build.",
  });
}

export async function persistBuildSessionBeforeTurn(
  resources: AppBuildResources,
  args: {
    plan: { buildSessionId: string; exists: boolean; create: boolean } | null;
    userId: string;
    runtimeSessionId: string;
    expectedRuntimeSessionId: string | null;
    message: string;
  }
): Promise<void> {
  if (!args.plan) return;
  if (args.plan.exists) {
    const updated = await resources.prisma.buildSession.updateMany({
      where: { id: args.plan.buildSessionId, userId: args.userId, runtimeSessionId: args.expectedRuntimeSessionId },
      data: { runtimeSessionId: args.runtimeSessionId },
    });
    if (updated.count !== 1) {
      throw new ConflictException({ code: "RUNTIME_CHANGED", message: "The app runtime changed. Please retry." });
    }
    return;
  }
  if (!args.plan.create) return;

  const title = args.message.slice(0, 100) || "New web chat";
  await resources.prisma.buildSession.create({
    data: {
      id: args.plan.buildSessionId,
      userId: args.userId,
      buildType: "app",
      history: args.message ? [{ role: "user", content: args.message }] : [],
      title,
      runtimeSessionId: args.runtimeSessionId,
      runtimeState: { version: 1, lastEventId: 0 },
    },
  });
}

export async function reapSettledOverlappingTurn(
  resources: AppBuildResources,
  args: { sessionId: string; turnId: string; buildSessionId: string | null }
): Promise<boolean> {
  let executionStatus: string | null = null;
  let terminalEventId: string | null = null;
  if (args.buildSessionId) {
    const executionId = `studio:${args.buildSessionId}:${args.turnId}`;
    try {
      const row = await resources.prisma.studioBuildExecution.findUnique({
        where: { executionId },
        select: { status: true, terminalEventId: true },
      });
      executionStatus = row?.status ?? null;
      terminalEventId = row?.terminalEventId ?? null;
    } catch (error) {
      if (!isMissingStudioLifecycleTable(error)) {
        resources.log.warn({ err: error, sid: args.sessionId, turnId: args.turnId }, "Studio overlapping-turn settlement lookup failed");
      }
    }
  }
  let redisStatus: ReturnType<typeof redisLogTerminalStatus> = null;
  try {
    const log = await getLog(args.sessionId);
    redisStatus = redisLogTerminalStatus(log?.events, args.turnId);
  } catch {
    // Fall back to the persisted execution.
  }
  const redisHasTurnEnd = redisStatus !== null;
  if (!shouldReapOverlappingStudioTurn({ executionStatus, terminalEventId, redisLogHasTurnEnd: redisHasTurnEnd })) {
    return false;
  }
  const terminalStatus =
    executionStatus === "FAILED"
      ? "failed"
      : executionStatus === "CANCELLED"
        ? "cancelled"
        : (redisStatus ?? (executionStatus === "DELIVERED" ? "completed" : "failed"));
  await endTurn(args.sessionId, { turnId: args.turnId, status: terminalStatus });
  resources.log.warn(
    { sid: args.sessionId, turnId: args.turnId, executionStatus, terminalEventId, redisLogHasTurnEnd: redisHasTurnEnd },
    "reaped settled Studio Redis turn so a new message can start"
  );
  return true;
}

export function resolveBuildLockKey(
  resources: AppBuildResources,
  args: {
    userId: string;
    buildSessionId: string | null;
    restoreFromSid: string | null;
    requestedSessionId: string | null;
    message: string;
  }
): string {
  if (args.requestedSessionId) {
    return `atoms:app-build:session:${args.userId}:${args.requestedSessionId}`;
  }
  if (args.buildSessionId) {
    return `atoms:app-build:studio:${args.userId}:${args.buildSessionId}`;
  }
  if (args.restoreFromSid) {
    return `atoms:app-build:restore:${args.userId}:${args.restoreFromSid}`;
  }
  const compactMessage = args.message.slice(0, 80).replace(/\s+/g, " ");
  return `atoms:app-build:fresh:${args.userId}:${Buffer.from(compactMessage).toString("base64url")}`;
}
