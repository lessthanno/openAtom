import { getRuntimeBlockingRedis } from "@/lib/runtime-redis";

export const PLANNER_ANSWER_CANCEL_POLL_SECONDS = 1;

export type PlannerBlockingRedis = {
  blpop(key: string, timeoutSeconds: number): Promise<string[] | null>;
  brpop(key: string, timeoutSeconds: number): Promise<string[] | null>;
  disconnect(): void;
};

export class StudioTurnCancelledError extends Error {
  constructor() {
    super("Studio turn cancelled while waiting for Planner input");
    this.name = "StudioTurnCancelledError";
  }
}

/**
 * Wait for a Planner question/decision answer without hiding a distributed
 * cancellation request behind one long blocking Redis command. Each pending
 * wait owns a dedicated blocking connection so concurrent Studio turns cannot
 * queue behind each other on ioredis' single command connection.
 */

export async function waitForPlannerListAnswer(args: {
  key: string;
  direction: "left" | "right";
  timeoutSeconds: number;
  isCancellationRequested: () => Promise<boolean>;
  clock?: { waitingMs: number };
  createBlockingRedis?: () => PlannerBlockingRedis;
}): Promise<string[] | null> {
  if (await args.isCancellationRequested()) {
    throw new StudioTurnCancelledError();
  }

  const redis = args.createBlockingRedis?.() ?? (getRuntimeBlockingRedis().duplicate() as PlannerBlockingRedis);
  const waitingSince = Date.now();
  const deadline = waitingSince + args.timeoutSeconds * 1000;
  try {
    while (Date.now() < deadline) {
      const answer =
        args.direction === "left"
          ? await redis.blpop(args.key, PLANNER_ANSWER_CANCEL_POLL_SECONDS)
          : await redis.brpop(args.key, PLANNER_ANSWER_CANCEL_POLL_SECONDS);

      // Cancellation wins even if an answer raced with the stop request. This
      // prevents a cancelled paid turn from resuming Planner work.
      if (await args.isCancellationRequested()) {
        throw new StudioTurnCancelledError();
      }
      if (answer) return answer;
    }
    return null;
  } finally {
    if (args.clock) args.clock.waitingMs += Math.max(0, Date.now() - waitingSince);
    redis.disconnect();
  }
}
