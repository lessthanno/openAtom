import type Anthropic from "@anthropic-ai/sdk";
import type { Options, SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  DEFAULT_SYSTEM_PROMPT,
  resolveClaudeAnthropicTransport,
  resolveStudioMaxTurns,
  resolveStudioResponseLanguage,
  sanitizeLiveToolOutput,
  studioProgressMessage,
  type ClaudeAgentLoopResult,
  type ToolName,
} from "./claude-sdk-runner";
import { buildStudioMissingMutationContinuePrompt, studioImplShouldContinueForMissingMutation } from "@/modules/app/studio-implementation-prompts";
import { newStudioAgentSessionId, RedisStudioAgentSessionStore, ScopedStudioAgentSessionStore } from "./studio-agent-session-store";
import { StudioAgentRuntimeError, type StudioAgentRuntime, type StudioAgentRuntimeRequest } from "./studio-agent-runtime";
import { type SdkModule, setupSdkTools, logger, MCP_SERVER_NAME } from "./agent-sdk/sdk-tools";
import { buildClaudeAgentSdkEnvironment, conversationContext } from "./agent-sdk/session-context";
import { StreamingTextGate, tokens, throwStableSdkFailure, assistantTranscriptText, resultStopReason } from "./agent-sdk/result";

const DEFAULT_TOTAL_BUDGET_MS = 5 * 60 * 60 * 1000;

const MAX_TURNS = 50;

export const STUDIO_PROGRESS_INSTRUCTIONS = [
  "Do not reveal private chain-of-thought, hidden request analysis, provider deliberation, or internal reasoning.",
  "Progress updates are optional and must be at most one short sentence describing an observable result or the action currently being executed.",
  'Never use filler or meta transitions such as "Good", "Great", "Now let me", "Let me check", "I will start by", or "The user wants".',
  "Tool calls and their structured results are the activity record. Do not repeat or concatenate those steps into long prose.",
  "A public-preview HMR WebSocket warning is not a delivery failure. If the page returns HTTP 200 and the platform browser gate proves requested interactions, do not inspect Vite internals solely to fix HMR.",
  "Finish once with a concise user-facing summary in the conversation language.",
].join(" ");

export class ClaudeAgentSdkRuntime implements StudioAgentRuntime {
  readonly id = "claude-agent-sdk";

  constructor(
    private readonly loadSdk: () => Promise<SdkModule> = () => import("@anthropic-ai/claude-agent-sdk"),
    private readonly injectedSessionStore?: RedisStudioAgentSessionStore
  ) {}

  async run(request: StudioAgentRuntimeRequest): Promise<ClaudeAgentLoopResult> {
    const startedAt = Date.now();
    const options = request.options;
    const agentKey = options.agentKey ?? "engineer";
    const responseLanguage = options.responseLanguage ?? resolveStudioResponseLanguage(request.userMessage, options.priorHistory);
    const totalBudgetMs = options.totalBudgetMs ?? DEFAULT_TOTAL_BUDGET_MS;
    const toolNames = options.toolNames?.length ? options.toolNames : (["Write", "Read", "Edit", "Bash", "Glob", "Grep"] as ToolName[]);
    const transport = resolveClaudeAnthropicTransport(request.env);
    const transcriptScopeId = options.transcriptScopeId?.trim();
    const projectKey = [request.session.userId ?? "anonymous", request.session.sessionId, agentKey, transcriptScopeId].filter(Boolean).join(":");
    const sessionStore = this.injectedSessionStore ?? new RedisStudioAgentSessionStore();
    let resumableSessionId = await sessionStore.latestResumableSession(projectKey);
    if (resumableSessionId && options.resetTranscriptBeforeRun) {
      await sessionStore.resetSession(projectKey, resumableSessionId);
      resumableSessionId = null;
    }
    const canResume = resumableSessionId !== null;
    const sdkSessionId = resumableSessionId ?? newStudioAgentSessionId();
    const scopedSessionStore = new ScopedStudioAgentSessionStore(sessionStore, projectKey);
    const sdk = await this.loadSdk();
    let mutationContinuations = 0;
    const { mcpServer, aliases, preToolUse, postToolUse, postToolFailure, liveEmitters, hasWrittenSource } = setupSdkTools(sdk, request, toolNames);
    const systemPrompt = [
      options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
      `CONVERSATION LANGUAGE\nRespond to the user in English. Keep code, file paths, identifiers and tool inputs unchanged. Generated app UI may still follow the language of the user's request.`,
      STUDIO_PROGRESS_INSTRUCTIONS,
    ]
      .filter(Boolean)
      .join("\n\n");
    const abortController = new AbortController();
    let budgetExpired = false;
    let cancellationRequested = false;
    let cancellationCheckRunning = false;
    const budgetTimer = setTimeout(() => {
      budgetExpired = true;
      abortController.abort();
    }, totalBudgetMs);
    budgetTimer.unref?.();
    const checkCancellation = async () => {
      if (!options.isCancellationRequested || cancellationCheckRunning || abortController.signal.aborted) return;
      cancellationCheckRunning = true;
      try {
        if (await options.isCancellationRequested()) {
          cancellationRequested = true;
          abortController.abort();
        }
      } catch (error) {
        logger.warn({
          event: "studio_agent_cancellation_probe_failed",
          sessionId: request.session.sessionId,
          agentKey,
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        cancellationCheckRunning = false;
      }
    };
    await checkCancellation();
    const cancellationTimer = options.isCancellationRequested ? setInterval(() => void checkCancellation(), 250) : null;
    cancellationTimer?.unref?.();
    const environment = buildClaudeAgentSdkEnvironment({
      token: transport.apiKey,
      baseUrl: transport.baseURL,
      headers: transport.defaultHeaders,
      totalBudgetMs,
    });
    const queryOptions: Options = {
      abortController,
      model: options.model ?? request.env.ANTHROPIC_DEFAULT_SONNET_MODEL,
      maxTurns: resolveStudioMaxTurns(options.maxTurns, MAX_TURNS),
      systemPrompt,
      tools: [],
      toolAliases: aliases,
      allowedTools: Object.values(aliases),
      mcpServers: { [MCP_SERVER_NAME]: mcpServer },
      strictMcpConfig: true,
      permissionMode: "dontAsk",
      hooks: {
        PreToolUse: [{ hooks: [preToolUse] }],
        PostToolUse: [{ hooks: [postToolUse] }],
        PostToolUseFailure: [{ hooks: [postToolFailure] }],
      },
      includePartialMessages: true,
      settingSources: [],
      skills: [],
      persistSession: true,
      sessionStore: scopedSessionStore,
      sessionStoreFlush: "eager",
      loadTimeoutMs: 30_000,
      cwd: process.cwd(),
      env: environment,
    };
    request.send({ phase: "invoking-claude", message: studioProgressMessage(responseLanguage, "starting") });

    const messages: Anthropic.MessageParam[] = [];
    let finalResult: SDKResultMessage | null = null;
    let streamedText = "";
    let queryPrompt: string = conversationContext(request, !canResume);
    let resumeThisQuery = canResume;
    const emitText = (content: string) => {
      streamedText = (streamedText + content).slice(-20_000);
      request.send({ content });
    };
    try {
      if (cancellationRequested) {
        return {
          turns: 0,
          stopReason: "cancelled",
          inputTokens: 0,
          outputTokens: 0,
          elapsedMs: Date.now() - startedAt,
          totalUsd: 0,
          messages,
        };
      }
      // A resumed Agent SDK transcript already contains its conversation.
      // Re-sending Studio's priorHistory here duplicates every past turn and
      // makes the context (and Gateway pre-authorization) grow exponentially.
      // Only the first SDK turn receives a bounded migration snapshot.
      for (;;) {
        finalResult = null;
        const iterationTextGate = new StreamingTextGate();
        const stream = sdk.query({
          prompt: queryPrompt,
          options: {
            ...queryOptions,
            ...(resumeThisQuery ? { resume: sdkSessionId } : { sessionId: sdkSessionId }),
          },
        });
        for await (const message of stream) {
          const event = message as SDKMessage;
          if (event.type === "stream_event") {
            const raw = event.event as unknown as { type?: string; index?: number; delta?: { type?: string; text?: string } };
            if (raw.type === "content_block_delta" && raw.delta?.type === "text_delta" && raw.delta.text) {
              iterationTextGate.push(raw.index ?? 0, raw.delta.text, emitText);
            }
          } else if (event.type === "assistant") {
            messages.push({ role: "assistant", content: event.message.content as Anthropic.ContentBlockParam[] });
          } else if (event.type === "system" && event.subtype === "api_retry") {
            request.send({
              phase: "invoking-claude",
              message: studioProgressMessage(responseLanguage, "network-retry", { retryDelaySeconds: Math.max(1, Math.round(event.retry_delay_ms / 1000)) }),
            });
          } else if (event.type === "result") {
            finalResult = event;
          }
        }
        iterationTextGate.finish(emitText);
        if (
          finalResult?.subtype === "success" &&
          studioImplShouldContinueForMissingMutation({
            requireSourceMutation: options.requireSourceMutation === true,
            wroteSource: hasWrittenSource(),
            continuationsUsed: mutationContinuations,
            remainingTurns: 1,
          })
        ) {
          mutationContinuations += 1;
          resumeThisQuery = true;
          queryPrompt = buildStudioMissingMutationContinuePrompt({ userRequest: request.userMessage });
          logger.warn({
            event: "studio_agent_sdk_missing_mutation_continue",
            sessionId: request.session.sessionId,
            agentKey,
            continuation: mutationContinuations,
          });
          request.send({
            phase: "invoking-claude",
            message: studioProgressMessage(responseLanguage, "continuing"),
          });
          continue;
        }
        break;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (cancellationRequested) {
        await sessionStore.resetSession(projectKey, sdkSessionId).catch(() => {});
        return {
          turns: finalResult?.num_turns ?? 0,
          stopReason: "cancelled",
          inputTokens: finalResult ? tokens(finalResult).inputTokens : 0,
          outputTokens: finalResult ? tokens(finalResult).outputTokens : 0,
          elapsedMs: Date.now() - startedAt,
          totalUsd: finalResult?.total_cost_usd ?? 0,
          messages,
        };
      }
      logger.error({
        err: error,
        event: "studio_agent_sdk_query_failed",
        sessionId: request.session.sessionId,
        agentKey,
        message: sanitizeLiveToolOutput(message).slice(-4_000),
      });
      // The SDK persists transcript entries eagerly, before a request has a
      // terminal result. Never resume that partial transcript: doing so
      // replays the failed user turn and causes duplicated/disappearing UI
      // state on the next retry.
      await sessionStore.resetSession(projectKey, sdkSessionId).catch((resetError) => {
        logger.error(`Failed to reset incomplete Agent SDK session ${sdkSessionId}: ${resetError instanceof Error ? resetError.message : String(resetError)}`);
      });
      throwStableSdkFailure(message, !budgetExpired, error);
      return {
        turns: finalResult?.num_turns ?? 0,
        stopReason: "budget_exceeded",
        inputTokens: finalResult ? tokens(finalResult).inputTokens : 0,
        outputTokens: finalResult ? tokens(finalResult).outputTokens : 0,
        elapsedMs: Date.now() - startedAt,
        totalUsd: finalResult?.total_cost_usd ?? 0,
        messages,
      };
    } finally {
      clearTimeout(budgetTimer);
      if (cancellationTimer) clearInterval(cancellationTimer);
      for (const emitter of liveEmitters.values()) emitter.flush();
      liveEmitters.clear();
    }

    if (cancellationRequested) {
      await sessionStore.resetSession(projectKey, sdkSessionId).catch(() => {});
      return {
        turns: finalResult?.num_turns ?? 0,
        stopReason: "cancelled",
        inputTokens: finalResult ? tokens(finalResult).inputTokens : 0,
        outputTokens: finalResult ? tokens(finalResult).outputTokens : 0,
        elapsedMs: Date.now() - startedAt,
        totalUsd: finalResult?.total_cost_usd ?? 0,
        messages,
      };
    }

    if (!finalResult) {
      await sessionStore.resetSession(projectKey, sdkSessionId).catch((resetError) => {
        logger.error(`Failed to reset result-less Agent SDK session ${sdkSessionId}: ${resetError instanceof Error ? resetError.message : String(resetError)}`);
      });
      throw new StudioAgentRuntimeError("MODEL_RUNTIME_INTERRUPTED", "The coding runtime ended before the task finished. Please retry.");
    }
    const usage = tokens(finalResult);
    if (finalResult.subtype === "success") {
      const finalText = finalResult.result.trim();
      const comparisonTail = finalText.slice(-Math.min(finalText.length, 240));
      if (finalText && (!comparisonTail || !streamedText.includes(comparisonTail))) {
        emitText(finalText);
      }
      if (finalText && (!comparisonTail || !assistantTranscriptText(messages).includes(comparisonTail))) {
        messages.push({ role: "assistant", content: finalText });
      }
    }
    if (finalResult.subtype !== "success") {
      await sessionStore.resetSession(projectKey, sdkSessionId).catch((resetError) => {
        logger.error(
          `Failed to reset unsuccessful Agent SDK session ${sdkSessionId}: ${resetError instanceof Error ? resetError.message : String(resetError)}`
        );
      });
      logger.error({
        event: "studio_agent_sdk_error_result",
        sessionId: request.session.sessionId,
        agentKey,
        subtype: finalResult.subtype,
        errors: finalResult.errors,
      });
      const resultError = finalResult.errors.join("\n");
      const exceededBound = finalResult.subtype === "error_max_turns" || finalResult.subtype === "error_max_budget_usd";
      throwStableSdkFailure(resultError, !exceededBound);
    } else {
      await sessionStore.markResumable(projectKey, sdkSessionId);
    }
    if (finalResult.subtype === "success" && options.postVerify) {
      try {
        const verification = await options.postVerify(request.sandbox, request.session);
        if (!verification.ok && verification.issues.length > 0) {
          request.send({
            type: "agent_speak",
            agentKey,
            content: "⚠ Self-check found issues:\n" + verification.issues.map((issue) => `- ${issue}`).join("\n"),
          });
        }
      } catch (error) {
        logger.warn({
          event: "studio_agent_post_verify_failed",
          sessionId: request.session.sessionId,
          agentKey,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      turns: finalResult.num_turns,
      stopReason: resultStopReason(finalResult),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      elapsedMs: finalResult.duration_ms,
      totalUsd: finalResult.total_cost_usd,
      messages,
      ...(finalResult.subtype === "success" && finalResult.result.trim() ? { completionText: finalResult.result.trim() } : {}),
    };
  }
}

export const claudeAgentSdkRuntime = new ClaudeAgentSdkRuntime();

export { buildClaudeAgentSdkEnvironment } from "./agent-sdk/session-context";
