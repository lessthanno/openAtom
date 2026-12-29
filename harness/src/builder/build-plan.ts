/**
 * BuildPlan — V2 orchestrator contract.
 *
 * The Planner persona emits a JSON BuildPlan. The orchestrator consumes it
 * as an internal execution contract. `roster` remains for wire compatibility,
 * but selects capability phases rather than user-visible assistant roles.
 */

import { z } from "zod";
import { STUDIO_CAPABILITY_IDS } from "./build-graph";
import { resolveStudioResponseLanguage, type StudioResponseLanguage } from "../studio/response-language";

/**
 * The canonical capability keys — literal type so the schema validates
 * compatibility roster entries at parse time.
 */
export const rosterStepSchema = z.object({
  personaKey: z.enum(STUDIO_CAPABILITY_IDS),
  mission: z.string().min(1).max(80),
  skills: z.array(z.string()).optional(),
});

// Normalize common productType aliases the Planner sometimes emits despite
// the schema in its system prompt. Seen in the wild: "app" (meant "web"),
// "webapp", "website", "assistant", "bot". Coerce before strict enum check
// so one bad token doesn't force the whole pipeline onto the fallback roster.
const productTypeNormalized = z.preprocess(
  (v) => {
    if (typeof v !== "string") return v;
    const s = v.trim().toLowerCase();
    if (s === "app" || s === "webapp" || s === "website") return "web";
    if (s === "assistant" || s === "bot" || s === "chatbot") return "agent";
    return s;
  },
  z.enum(["agent", "web"])
);

export const buildPlanSchema = z
  .object({
    intent: z.string().min(1).max(200),
    productType: productTypeNormalized,
    changeMode: z.enum(["create", "iterate", "inspect"]).default("create"),
    roster: z.array(rosterStepSchema).min(1).max(STUDIO_CAPABILITY_IDS.length),
    constraints: z.array(z.string().min(1).max(180)).max(8).default([]),
    acceptanceCriteria: z.array(z.string().min(1).max(240)).max(8).default([]),
    riskFlags: z.array(z.string().min(1).max(180)).max(6).default([]),
    attachmentSummary: z.string().max(2000).optional(),
    rationale: z.string().max(300).optional(),
  })
  .superRefine((plan, context) => {
    const keys = plan.roster.map((step) => step.personaKey);
    if (keys[0] !== "planner") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["roster"],
        message: "roster must start with planner",
      });
    }
    if (new Set(keys).size !== keys.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["roster"],
        message: "roster capability keys must be unique",
      });
    }
  });

/**
 * Clarify request — Planner's alternative output when the user's prompt is
 * genuinely too vague for a committed execution contract. Renders as one
 * blocking question; after the answer the Planner must choose a safe plan.
 */
export const clarifyQuestionSchema = z.object({
  id: z.string().min(1).max(40),
  q: z.string().min(1).max(120),
  type: z.enum(["choice", "text"]).default("choice"),
  options: z.array(z.string().min(1).max(60)).max(6).optional(),
});

export const clarifyRequestSchema = z.object({
  kind: z.literal("ask"),
  reason: z.string().min(1).max(200),
  questions: z.array(clarifyQuestionSchema).length(1),
});

export type BuildPlan = z.infer<typeof buildPlanSchema>;
export type RosterStep = z.infer<typeof rosterStepSchema>;
export type ClarifyRequest = z.infer<typeof clarifyRequestSchema>;
export type ClarifyQuestion = z.infer<typeof clarifyQuestionSchema>;

export type PlannerResponse = { kind: "plan"; plan: BuildPlan } | { kind: "ask"; request: ClarifyRequest } | { kind: "invalid"; raw: string };

/**
 * Extract a JSON object from a Planner response. The Planner's system prompt
 * directs it to output bare JSON, but in practice LLMs sometimes wrap it in
 * ```json fences``` or add trailing commentary. Be forgiving about noise but
 * strict about structure.
 */
function extractJsonObject(raw: string): string | null {
  const trimmed = raw.trim();
  // Strip triple-backtick fences if present.
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const body = fence?.[1] ?? trimmed;
  // Find the first { and its matching }. If Planner added prose, this still
  // extracts the JSON island.
  const start = body.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}") {
      depth--;
      if (depth === 0) return body.slice(start, i + 1);
    }
  }
  return null;
}

export function parseBuildPlan(raw: string): BuildPlan | null {
  const json = extractJsonObject(raw);
  if (!json) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const result = buildPlanSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/**
 * Parse Planner's raw output into either a BuildPlan or a ClarifyRequest.
 * The Planner commits to one shape per response — this discriminator lets
 * the orchestrator branch cleanly (execute roster vs. ask user).
 */
export function parsePlannerResponse(raw: string): PlannerResponse {
  const json = extractJsonObject(raw);
  if (!json) return { kind: "invalid", raw };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { kind: "invalid", raw };
  }
  // Try clarify first — it has a discriminator field. If the Planner
  // emitted a plan without `kind`, fall through to the plan schema.
  if (parsed && typeof parsed === "object" && (parsed as { kind?: unknown }).kind === "ask") {
    const ask = clarifyRequestSchema.safeParse(parsed);
    if (ask.success) return { kind: "ask", request: ask.data };
  }
  const plan = buildPlanSchema.safeParse(parsed);
  if (plan.success) return { kind: "plan", plan: plan.data };
  return { kind: "invalid", raw };
}

/**
 * Fallback execution contract — used when planning fails. It stays small and
 * deterministic so a model formatting error never re-introduces fake roles.
 */
export function fallbackPlan(
  input: string,
  productType: "agent" | "web",
  // Kept for signature stability; researcher persona retired in C2b.
  _hasGithubUrl: boolean,
  language: StudioResponseLanguage = resolveStudioResponseLanguage(input)
): BuildPlan {
  const zh = language === "Chinese";
  const roster: RosterStep[] = [{ personaKey: "planner", mission: zh ? "确定实现方案" : "Decide the build shape" }];
  if (productType === "web") {
    roster.push({ personaKey: "designer", mission: zh ? "确定界面风格" : "Set visual direction" });
  }
  return {
    intent: input.trim().slice(0, 200) || (zh ? "继续当前任务" : "Continue the current task"),
    productType,
    changeMode: "create",
    roster,
    constraints: [],
    acceptanceCriteria: zh
      ? ["实现本次要求的功能，保留其他行为", "运行适用的构建和验证检查"]
      : ["Implement the requested behavior without unrelated changes", "Run the applicable build and verification checks"],
    riskFlags: [],
    rationale: zh ? "未能获取完整计划，将按基本步骤继续。" : "Using the minimum internal execution path because planning output was unavailable.",
  };
}
