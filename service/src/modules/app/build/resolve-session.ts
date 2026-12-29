import { AppRuntimeError, loadAppRuntimeEnv } from "@/lib/app-runtime";
import { getSession } from "@/lib/e2b-sessions";
import { BadRequestException, InternalServerErrorException } from "@nestjs/common";
import type { BuildAppDto } from "../dto";
import { type AppBuildResources } from "./resources";

export async function resolveBuildSession(resources: AppBuildResources, body: BuildAppDto, userId: string) {
  const message = (body.message ?? "").trim();
  const restoreFromSid = body.restoreFromSid?.trim() || null;
  const buildSessionId = body.buildSessionId?.trim() || null;
  // Preview restoration is a separate runtime operation. Never let an old
  // client turn an E2B refresh into a build turn or a new task SSE timeline.
  if (!message && restoreFromSid) {
    throw new BadRequestException({
      code: "PREVIEW_RESTORE_ENDPOINT_REQUIRED",
      message: "Restore Preview with /api/app/:id/runtime/restore.",
    });
  }
  // A build request must carry a user instruction unless it is reconnecting
  // to a known active task stream by runtime session id.
  if (!message && !restoreFromSid && !body.sessionId) {
    throw new BadRequestException({
      code: "BAD_REQUEST",
      message: "message is required",
    });
  }

  let env;
  try {
    env = loadAppRuntimeEnv(resources.configService);
  } catch (err) {
    if (err instanceof AppRuntimeError) {
      throw new InternalServerErrorException({
        code: "ENV_MISSING",
        message: err.message,
      });
    }
    throw err;
  }

  const requestedSessionId = body.sessionId?.trim() || null;
  await resources.refs.assertBuildSessionOwner({ id: userId }, buildSessionId);
  if (restoreFromSid && restoreFromSid !== buildSessionId) {
    await resources.refs.resolveRuntimeSessionRef(restoreFromSid, { id: userId });
  }
  const buildSessionLink = buildSessionId
    ? await resources.prisma.buildSession.findUnique({
        where: { id: buildSessionId, userId, buildType: "app" },
        select: { runtimeSessionId: true, builtAgentId: true },
      })
    : null;
  const buildSessionRuntimeId = buildSessionLink?.runtimeSessionId?.trim() || null;
  const buildSessionBuiltAgentId = buildSessionLink?.builtAgentId?.trim() || null;
  // A tab may still hold the runtime from before another tab restored the project.
  const runtimeId = buildSessionRuntimeId ?? requestedSessionId;
  const existingSession = runtimeId ? await getSession(runtimeId) : null;
  if (!existingSession && requestedSessionId && !buildSessionRuntimeId) {
    // Planning starts before a sandbox exists. Check the recorded owner
    // before looking up a pending turn or reattaching to its event log.
    const pending = await resources.refs.resolveRuntimeSessionRef(requestedSessionId, { id: userId });
    if (buildSessionId && pending.buildSessionId !== buildSessionId) resources.refs.runtimeForbidden();
  }
  if (existingSession) {
    await resources.refs.assertRuntimeOwner({ id: userId }, existingSession.sessionId, existingSession);
    if (buildSessionId && existingSession.buildSessionId !== buildSessionId && (existingSession.buildSessionId || !buildSessionRuntimeId)) {
      resources.refs.runtimeForbidden();
    }
  }
  return { message, restoreFromSid, buildSessionId, env, requestedSessionId, buildSessionRuntimeId, buildSessionBuiltAgentId, existingSession };
}
