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
  const buildSessionLink = buildSessionId
    ? await resources.prisma.buildSession
        .findUnique({
          where: { id: buildSessionId },
          select: { runtimeSessionId: true, builtAgentId: true },
        })
        .then((row) => row ?? null)
        .catch(() => null)
    : null;
  const buildSessionRuntimeId = buildSessionLink?.runtimeSessionId?.trim() || null;
  const buildSessionBuiltAgentId = buildSessionLink?.builtAgentId?.trim() || null;
  const existingSession = requestedSessionId ? await getSession(requestedSessionId) : buildSessionRuntimeId ? await getSession(buildSessionRuntimeId) : null;
  if (existingSession) {
    await resources.refs.assertRuntimeOwner({ id: userId }, requestedSessionId ?? buildSessionRuntimeId ?? existingSession.sessionId, existingSession);
  }
  return { message, restoreFromSid, buildSessionId, env, requestedSessionId, buildSessionRuntimeId, buildSessionBuiltAgentId, existingSession };
}
