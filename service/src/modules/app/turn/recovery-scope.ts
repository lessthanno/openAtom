import { createHash } from "node:crypto";
import { z } from "zod";
import type { StudioBuildCheckpoint } from "@atoms-demo/harness";
import type { PrismaService } from "@/infra/prisma/prisma.service";
import { studioStorageRequirements } from "../studio-persistence-routing";
import type { StudioPlanGateResult } from "../studio-plan-gate";
import { webStacks, type WebStack } from "./stack-selection";

// Server-owned metadata only. Never derive an approval from chat history, generated
// files, runtimeState (a browser projection) or an app's own delivery manifest.
const receipt = z.object({
  requestHash: z.string().length(64),
  stack: z.custom<WebStack>((s) => typeof s === "string" && Object.hasOwn(webStacks, s)).optional(),
  taskActions: z.object({ edit: z.boolean(), clearCompleted: z.boolean(), networkRecovery: z.literal(true).optional() }).optional(),
  database: z.boolean(),
  restoreAfterReload: z.boolean(),
  restoreBoard: z.boolean(),
});
export type RecoveryScope = z.infer<typeof receipt>;
export type ScopedCheckpoint = StudioBuildCheckpoint & { studioScope?: RecoveryScope };

export function requestHash(message: string) {
  return createHash("sha256").update(message.trim()).digest("hex");
}

export function initialScope(message: string, plan: StudioPlanGateResult): RecoveryScope {
  const storage = plan.taskStorage ?? studioStorageRequirements({
    firstBuild: true,
    userRequest: [message, plan.clarifications].filter(Boolean).join("\n"),
    approvedPlan: plan.summary,
    buildSpec: plan.brief,
  });
  return {
    requestHash: requestHash(message),
    ...(plan.stackSelection?.ok ? { stack: plan.stackSelection.stack } : {}),
    ...(plan.taskActions ? { taskActions: plan.taskActions } : {}),
    database: storage.database,
    restoreAfterReload: storage.restoreAfterReload,
    restoreBoard: Boolean(storage.restoreBoard),
  };
}

export async function recoverScope(
  prisma: Pick<PrismaService, "studioBuildExecution">,
  buildSessionId: string,
  executionId: string,
  message: string,
) {
  // Never search backwards through prior failures past a delivered, cancelled
  // or unrelated turn. Resolve the prior state before creating a new row.
  const prior = await prisma.studioBuildExecution.findFirst({
    where: { buildSessionId, executionId: { not: executionId } },
    orderBy: [{ createdAt: "desc" }, { executionId: "desc" }],
    select: { executionId: true, status: true },
  });
  if (!prior || !["FAILED", "IMPLEMENTING", "IMPLEMENTED", "FINALIZING"].includes(prior.status)) return;
  const row = await prisma.studioBuildExecution.findFirst({
    where: { buildSessionId, executionId: prior.executionId },
    select: { checkpoint: true, status: true },
  });
  const checkpoint = row?.checkpoint as unknown as ScopedCheckpoint | null;
  if (checkpoint?.executionId !== prior.executionId || !checkpoint.studioScope) return;
  const scope = receipt.safeParse(checkpoint.studioScope);
  if (
    !scope.success ||
    (scope.data.requestHash !== requestHash(message) && !/^(?:继续(?:吧|上次的任务)?|continue|resume)[。.!！]?$/i.test(message.trim()))
  )
    return;
  if (row && ["IMPLEMENTING", "IMPLEMENTED", "FINALIZING"].includes(row.status)) return "unsettled" as const;
  if (row?.status === "FAILED" && checkpoint.status === "failed") return scope.data;
}
