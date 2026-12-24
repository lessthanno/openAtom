import type { OrchestratorEvent, OrchestratorRequest } from "../types";
import { type OrchestratorOptions, createOrchestrationContext } from "./orchestration/orchestration-context";
import { preparePlan } from "./orchestration/prepare-plan";
import { executePlan } from "./orchestration/execute-plan";

export async function* orchestrate(request: OrchestratorRequest, options: OrchestratorOptions = {}): AsyncGenerator<OrchestratorEvent, void, unknown> {
  const ctx = createOrchestrationContext(request, options);
  if (await ctx.cancellationRequested()) return;
  const result = yield* preparePlan(ctx);
  if (!result) return;
  yield* executePlan(ctx, result.plan, result.fromPlanner, result.githubCtx);
}

export type { AskUser } from "./orchestration/orchestration-context";
export type { OrchestratorOptions } from "./orchestration/orchestration-context";
