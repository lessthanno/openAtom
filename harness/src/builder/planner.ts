/**
 * Planner runner — invokes the Planner persona with Haiku to produce a
 * BuildPlan from the user's raw input. Falls back to a V1-shaped roster on
 * any failure so the build never breaks on a bad Planner response.
 */

import { runClaude } from "../llm/claude-cli";
import { PLANNER, localizePersona } from "./personas";
import { resolveStudioResponseLanguage, studioLanguageDirective, type StudioResponseLanguage } from "../studio/response-language";
import { parsePlannerResponse, fallbackPlan, type BuildPlan } from "./build-plan";
import { createRuntimeState, query, type AgentRuntimeState } from "../runtime/runtime";

const PLANNER_MODEL = process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL ?? "claude-haiku-4-5";

export interface RunPlannerRequest {
  input: string;
  responseLanguage?: StudioResponseLanguage;
  productType: "agent" | "web";
  hasGithubUrl: boolean;
}

export interface RunPlannerResult {
  plan: BuildPlan;
  /** True if the Planner emitted a valid plan; false if we fell back. */
  fromPlanner: boolean;
  /** Raw Planner output for debugging (logged, not shown to user). */
  rawOutput?: string;
}

export interface RunPlannerOptions {
  runner?: typeof runClaude;
  runtimeState?: AgentRuntimeState;
  onStateChange?: (state: AgentRuntimeState) => void;
}

export async function runPlanner(req: RunPlannerRequest, options: RunPlannerOptions = {}): Promise<RunPlannerResult> {
  const runner = options.runner ?? runClaude;
  const language = req.responseLanguage ?? resolveStudioResponseLanguage(req.input, options.runtimeState?.messages);
  const planner = localizePersona(PLANNER, language);
  const userPrompt = buildPlannerUserPrompt(req);
  let raw = "";
  try {
    const runtimeState = createRuntimeState(options.runtimeState);
    const runtimeQuery = query({
      userMessage: userPrompt,
      rawInput: req.input,
      responseLanguage: language,
      systemPrompt: planner.systemPrompt + "\n\n" + studioLanguageDirective(language),
      model: PLANNER_MODEL,
      runner,
      state: runtimeState,
      mode: "query",
      agent: {
        key: planner.key,
        name: planner.name,
        role: planner.role,
      },
    });
    while (true) {
      const step = await runtimeQuery.next();
      if (step.done) {
        options.onStateChange?.(step.value.state);
        break;
      }
      if (step.value.kind === "token") raw += step.value.text;
    }
  } catch {
    return {
      plan: fallbackPlan(req.input, req.productType, req.hasGithubUrl, language),
      fromPlanner: false,
    };
  }

  const response = parsePlannerResponse(raw);
  // Non-interactive helper — if the Planner tried to ask, we can't answer,
  // so treat as ambiguous and fall back. (The interactive path is in
  // orchestrator.ts, which loops via askUser.)
  if (response.kind !== "plan") {
    return {
      plan: fallbackPlan(req.input, req.productType, req.hasGithubUrl, language),
      fromPlanner: false,
      rawOutput: raw,
    };
  }

  return { plan: response.plan, fromPlanner: true, rawOutput: raw };
}

function buildPlannerUserPrompt(req: RunPlannerRequest): string {
  const lines = [
    `User build request: ${req.input}`,
    `Declared productType: ${req.productType}`,
    `GitHub URL provided: ${req.hasGithubUrl ? "yes" : "no"}`,
    ``,
    `Emit the BuildPlan JSON now.`,
  ];
  return lines.join("\n");
}
