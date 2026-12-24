import { createLogger, getOpenObserveConfigFromEnv, type Logger } from "@atoms-demo/logger";
import { z } from "zod";

let _log: Logger | null = null;
function getLog(): Logger {
  if (!_log)
    _log = createLogger({
      name: "decision-primitive",
      openobserve: getOpenObserveConfigFromEnv("decision-primitive") ?? false,
    });
  return _log;
}
export { getLog as getDecisionPrimitiveLogger };

export const AskDecision = z.object({
  type: z.literal("ask"),
  id: z.string(),
  prompt: z.string(),
  placeholder: z.string().optional(),
});

export const ChooseDecision = z.object({
  type: z.literal("choose"),
  id: z.string(),
  prompt: z.string(),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
  multi: z.boolean().default(false),
});

export const ChecklistDecision = z.object({
  type: z.literal("checklist"),
  id: z.string(),
  prompt: z.string(),
  items: z.array(z.object({ id: z.string(), label: z.string() })),
});

export const BlockerDecision = z.object({
  type: z.literal("blocker"),
  id: z.string(),
  prompt: z.string(),
  severity: z.enum(["info", "warn", "error"]),
});

export const Decision = z.discriminatedUnion("type", [AskDecision, ChooseDecision, ChecklistDecision, BlockerDecision]);

export type AskDecision = z.infer<typeof AskDecision>;
export type ChooseDecision = z.infer<typeof ChooseDecision>;
export type ChecklistDecision = z.infer<typeof ChecklistDecision>;
export type BlockerDecision = z.infer<typeof BlockerDecision>;
export type Decision = z.infer<typeof Decision>;
