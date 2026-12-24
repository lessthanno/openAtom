import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { AuthUser } from "@/common/guards/auth.guard";
import { publishEvent } from "@/lib/session-events";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { SessionRepository } from "./session.repository";

export interface DecisionAnswer {
  decisionId: string;
  question: string;
  options?: unknown;
  userChoice?: unknown;
  requestId?: string;
}
export async function saveDecisionAnswer(repo: SessionRepository, user: AuthUser, sid: string, body: DecisionAnswer) {
  const session = await repo.findById(sid);
  if (!session) {
    throw new BadRequestException({
      code: "SESSION_NOT_FOUND",
      message: "Session not found.",
    });
  }
  if (session.userId !== user.id) {
    throw new ForbiddenException({
      code: "FORBIDDEN",
      message: "Forbidden",
    });
  }
  const row = await repo.saveDecisionAnswer({
    sessionId: sid,
    decisionId: body.decisionId,
    question: body.question,
    options: body.options,
    userChoice: body.userChoice,
  });
  const redis = getRuntimeRedis();
  await redis.lpush(
    `decision:answer:${sid}:${body.decisionId}`,
    JSON.stringify({
      decisionId: body.decisionId,
      userChoice: body.userChoice,
      requestId: body.requestId ?? null,
    })
  );
  publishEvent(sid, {
    type: "decision_answer",
    decisionId: body.decisionId,
    requestId: body.requestId ?? null,
    answeredAt: new Date().toISOString(),
  });
  return { ok: true, id: row.id };
}
