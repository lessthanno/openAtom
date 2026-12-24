import { runClaude } from "../../llm/claude-cli";
import { type StudioBuildGraph, type StudioBuildGraphNode } from "../../builder/build-graph";
import type { AgentQuestion, OrchestratorAttachment, OrchestratorRequest } from "../../types";
import { createRuntimeState, type AgentRuntimeState, type AgentRuntimeRunner } from "../runtime";
import type { RunClaudeOptions } from "../../llm/claude-cli";
import { type StudioBuildCheckpoint, type StudioBuildRuntimeAdapter } from "../studio-build-runtime";

export type ImageAttachmentInput = NonNullable<RunClaudeOptions["imageAttachments"]>;

function isImageAttachment(attachment: OrchestratorAttachment): boolean {
  const mime = (attachment.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return mime === "image/jpeg" || mime === "image/png" || mime === "image/gif" || mime === "image/webp";
}

/** Caller-supplied hook: the service layer parks a resolver keyed by
 *  session id, the `/build/answer` endpoint resolves it with the user's
 *  answers, and control returns here. */

export type AskUser = (questions: AgentQuestion[], requestId?: string) => Promise<Record<string, string>>;

export interface OrchestratorOptions {
  askUser?: AskUser;
  runner?: typeof runClaude;
  runtimeState?: AgentRuntimeState;
  onStateChange?: (state: AgentRuntimeState) => void;
  /** Internal hand-off for Studio runtime routing; never project as UI roles. */
  onBuildGraph?: (graph: StudioBuildGraph) => void;
  /** @deprecated Observer-only Phase 1 hook. It cannot attest artifacts or gates. */
  onCapabilityRoute?: (node: StudioBuildGraphNode, graph: StudioBuildGraph) => void | Promise<void>;
  /** Executable runtime adapter for artifacts, snapshots, gates, and checkpoints. */
  buildRuntime?: StudioBuildRuntimeAdapter;
  buildExecutionId?: string;
  onBuildCheckpoint?: (checkpoint: StudioBuildCheckpoint) => void | Promise<void>;
  awaitAnswer?: (decisionId: string) => Promise<unknown>;
  executeTool?: (name: string, input: unknown) => Promise<{ result: string; isError?: boolean }>;
  /** Distributed turn-cancellation probe. Checked before every paid model step. */
  isCancellationRequested?: () => boolean | Promise<boolean>;
}

/** Detect whether the input is primarily Chinese (CJK). */

function detectUserLanguage(input: string): "Chinese" | "English" {
  const cjkCount = (input.match(/[一-鿿㐀-䶿]/g) ?? []).length;
  return cjkCount / Math.max(input.length, 1) > 0.1 ? "Chinese" : "English";
}

export function createOrchestrationContext(request: OrchestratorRequest, options: OrchestratorOptions) {
  const runner = options.runner ?? runClaude;
  const cancellationRequested = async (): Promise<boolean> => Boolean(await options.isCancellationRequested?.());

  const cancellationAwareRunner: AgentRuntimeRunner = (userPrompt, systemPrompt, runnerOptions = {}) =>
    runner(userPrompt, systemPrompt, {
      ...runnerOptions,
      ...(options.isCancellationRequested ? { isCancellationRequested: options.isCancellationRequested } : {}),
    });
  const userLanguage = detectUserLanguage(request.input);
  const langDirective = `IMPORTANT: Studio conversation, plans, questions, and summaries must be in English. Generated app UI may follow the user's request language (${userLanguage} detected from the current request).`;
  const productType: "agent" | "web" = request.buildType === "app" ? "web" : "agent";
  const current = { runtimeState: createRuntimeState(options.runtimeState) };
  const allowedFetchUrls = [...new Set((request.attachments ?? []).filter((item) => !isImageAttachment(item)).map((item) => item.url))];
  const imageAttachments = (request.attachments ?? []).filter(isImageAttachment).map((item) => ({
    name: item.name,
    url: item.url,
    ...(item.contentType ? { contentType: item.contentType } : {}),
  }));
  const commitRuntimeState = (next: AgentRuntimeState): void => {
    current.runtimeState = createRuntimeState(next);
    options.onStateChange?.(current.runtimeState);
  };
  return {
    request,
    options,
    runner,
    cancellationRequested,
    cancellationAwareRunner,
    userLanguage,
    langDirective,
    productType,
    allowedFetchUrls,
    imageAttachments,
    commitRuntimeState,
    current,
  };
}
export type OrchestrationContext = ReturnType<typeof createOrchestrationContext>;
