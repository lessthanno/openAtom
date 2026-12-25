import { StudioAgentRuntimeError } from "@/lib/studio-agent-runtime";
import { compactStudioPromptText } from "../studio-implementation-prompts";
import { isStudioSandboxLifecycleError } from "../studio-sandbox-recovery";
import { type BuildTurnHistoryMessage, type PersistedRuntimeContextWindow } from "./turn-history";

export const STUDIO_IMPL_MAX_ATTEMPTS = 3;

export const STUDIO_IMPL_INITIAL_MAX_TURNS = 24;

export const STUDIO_IMPL_REPAIR_MAX_TURNS = 8;

/**
 * A coding-runtime interruption is not itself a failed build. The workspace is
 * the durable product artifact, so these outcomes must flow through the same
 * deterministic code/browser/data gates as a normal `end_turn`. This keeps a
 * valid Preview from being relabelled as failed merely because the model hit a
 * turn boundary, transport error, or no-progress guard after writing it.
 */

export function isStudioImplementationRuntimeInterruption(stopReason: string | null): boolean {
  return stopReason === "error" || stopReason === "budget_exceeded" || stopReason === "max_turns" || stopReason === "no_progress";
}

/**
 * A transport exception can escape before the runtime has a chance to return
 * `stopReason: "error"`. If tools already wrote files, the durable workspace
 * still has to decide the build outcome. Stable product errors and sandbox
 * lifecycle failures keep their dedicated recovery/error paths.
 */

export function isStudioImplementationTransportInterruption(error: unknown, seen = new Set<unknown>()): boolean {
  if (error instanceof StudioAgentRuntimeError || isStudioSandboxLifecycleError(error)) return false;
  if (error && typeof error === "object") {
    if (seen.has(error)) return false;
    seen.add(error);
  }

  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
        ? ((error as { message: string }).message ?? "")
        : typeof error === "string"
          ? error
          : "";
  if (
    /fetch failed|socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT)|premature close|other side closed|(?:connection|stream)[^\n]{0,80}(?:closed|ended|interrupted|reset)/i.test(
      message
    )
  ) {
    return true;
  }

  if (error && typeof error === "object") {
    const nested = error as { cause?: unknown; errors?: unknown };
    if (isStudioImplementationTransportInterruption(nested.cause, seen)) return true;
    if (Array.isArray(nested.errors)) {
      return nested.errors.some((candidate) => isStudioImplementationTransportInterruption(candidate, seen));
    }
  }
  return false;
}

export function studioImplementationRunPolicy(
  attempt: number,
  options?: { mutationOnly?: boolean }
): { maxTurns: number; includeConversationContext: boolean } {
  return attempt <= 1 || options?.mutationOnly
    ? { maxTurns: STUDIO_IMPL_INITIAL_MAX_TURNS, includeConversationContext: true }
    : { maxTurns: STUDIO_IMPL_REPAIR_MAX_TURNS, includeConversationContext: false };
}

export const GENERATED_APP_LANGUAGE_RULE =
  "[GENERATED APP LANGUAGE]\nWrite every user-facing string in the generated app in the language of the user's request (a Chinese request gets a Chinese UI), unless the user asks for another language. Preserve proper nouns, brand names, code identifiers and quoted text.\n";

export function parsePlannerIntent(content: string): string {
  try {
    const parsed = JSON.parse(content) as { intent?: unknown; rationale?: unknown };
    return [typeof parsed.intent === "string" ? parsed.intent : "", typeof parsed.rationale === "string" ? parsed.rationale : ""]
      .filter((part) => part.trim())
      .join("\n");
  } catch {
    return "";
  }
}

export function buildPartialBuildResumeSkillMd(args: {
  message: string;
  history: BuildTurnHistoryMessage[];
  runtimeState?: { contextWindow?: PersistedRuntimeContextWindow | null } | null;
}): string | null {
  const history = args.history.filter((item) => typeof item.content === "string" && item.content.trim());
  const originalUser = history.find((item) => item.role === "user")?.content.trim();
  if (!originalUser) return null;

  const assistantMessages = history.filter((item) => item.role === "assistant").map((item) => item.content.trim());

  const plannerContext = [
    ...(args.runtimeState?.contextWindow?.plannerIntent ? [args.runtimeState.contextWindow.plannerIntent] : []),
    ...(args.runtimeState?.contextWindow?.plannerRationale ? [args.runtimeState.contextWindow.plannerRationale] : []),
    ...assistantMessages.map(parsePlannerIntent).filter(Boolean),
  ]
    .join("\n\n")
    .trim();
  const designContext = assistantMessages
    .filter((content) => !parsePlannerIntent(content))
    .slice(-3)
    .join("\n\n")
    .trim();
  if (!plannerContext && !designContext) return null;

  return [
    "name: Resumed Studio Web App",
    "description: Continue a Studio web build from saved planner and designer context after the previous sandbox stopped before a code snapshot was saved.",
    "productType: web",
    "",
    "## Resume Contract",
    "- Continue from the saved build context below; do not infer resume intent from magic words.",
    "- The previous sandbox stopped before SKILL.md/source could be snapshotted, so implement a fresh codebase from this reconstructed spec.",
    "- Treat the current user message as the latest instruction on top of the saved context.",
    "- Do not re-run product discovery, ask what to build, or repeat planner/designer output. Start implementation now.",
    "- Preserve the original request and visual direction as the source of truth.",
    "",
    "## Original User Request",
    compactStudioPromptText(originalUser, 1600),
    "",
    "## Current User Message",
    compactStudioPromptText(args.message, 1200),
    "",
    "## Pages",
    "- `/`: Main responsive web app satisfying the original user request.",
    "",
    "## Implementation Requirements",
    "- Replace the starter scaffold in `frontend/src/App.tsx` with the real app UI.",
    "- Override any starter instructions asking you to test each endpoint. Only GET the home page for a smoke check. Never write test data into Preview. Leave mutation tests to isolated delivery probes.",
    "- For interactive, persistence, or download behavior, read the workspace `CLAUDE.md` delivery-evidence contract and create the required real `.atoms-delivery.json` probes.",
    "- Write every user-facing string in the generated app in the language of the user's request (a Chinese request gets a Chinese UI), unless the user asks for another language.",
    "- Build for both mobile and desktop; avoid horizontal overflow at 360px width.",
    "- Do not use fake domain data when the request requires live/current data.",
    "",
    ...(plannerContext ? ["## Saved Planner Context", compactStudioPromptText(plannerContext, 2200), ""] : []),
    ...(designContext ? ["## Saved Designer Context", compactStudioPromptText(designContext, 2600), ""] : []),
    "## Completion Criteria",
    "- The main route returns HTTP 200.",
    "- The visible page no longer shows the default blank-canvas scaffold.",
    "- All imported files/components exist and are wired into a visible route.",
    "- The result follows the saved planner/designer context above.",
  ].join("\n");
}

export function shouldUseStudioDirectPatchMode(args: { existingSkillMd?: string | null; deliveryManifestText?: string | null }): boolean {
  return Boolean(args.existingSkillMd?.trim() || args.deliveryManifestText?.trim());
}

export function buildExistingSourceIterationSkillMd(args: { message: string; history: BuildTurnHistoryMessage[] }): string {
  const originalUser = args.history.find((item) => item.role === "user" && item.content.trim())?.content.trim();
  return [
    "name: Existing Studio Web App",
    "description: Continue editing the generated source already present in this Studio workspace.",
    "productType: web",
    "",
    "## Iteration Contract",
    "- Existing source is authoritative. Inspect and patch it in place; do not rebuild the app from scratch.",
    "- Treat the current user message as a modification request on top of the working app.",
    "- Preserve unrelated routes, components, behavior, accessibility, responsive layout, and storage architecture.",
    "- Do not add a database, API, dependency, or new product domain unless the current request requires it.",
    "",
    ...(originalUser ? ["## Original User Request", compactStudioPromptText(originalUser, 1600), ""] : []),
    "## Current User Message",
    compactStudioPromptText(args.message, 1200),
    "",
    "## Pages",
    "- `/`: Preserve the existing generated app and apply only the requested change.",
    "",
    "## Completion Criteria",
    "- The requested change is visible and interactive in the existing app.",
    "- Existing behavior remains intact.",
    "- The main route returns HTTP 200 and passes the delivery gates.",
  ].join("\n");
}
