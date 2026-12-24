import type Anthropic from "@anthropic-ai/sdk";
import { generateStudioModelMessage, type AnthropicLikeMessageParam, type AnthropicLikeTool } from "../../llm/genkit-runtime";

const CANCELLATION_POLL_INTERVAL_MS = 100;

const TURN_CANCELLED_ABORT_REASON = "studio-turn-cancelled";

function getApiKey(): string | null {
  return process.env.ANTHROPIC_AUTH_TOKEN ?? process.env.ANTHROPIC_API_KEY ?? process.env.OPENROUTER_API_KEY ?? null;
}

export interface PlanModeLlmClient {
  create: (params: Anthropic.Messages.MessageCreateParamsNonStreaming, options?: PlanModeLlmRequestOptions) => Promise<Anthropic.Messages.Message>;
}

export interface PlanModeLlmRequestOptions {
  signal?: AbortSignal;
  /** Plan-mode owns retries so one logical turn cannot be billed twice. */
  maxRetries?: number;
}

export class PlanModeCancelledError extends Error {
  constructor() {
    super("Studio turn cancelled");
    this.name = "PlanModeCancelledError";
  }
}

export async function cancellationRequested(probe?: () => boolean | Promise<boolean>): Promise<boolean> {
  if (!probe) return false;
  try {
    return Boolean(await probe());
  } catch {
    // A transient cancellation-store read failure must not fail the plan.
    return false;
  }
}

export async function createPlanModeMessage(
  client: PlanModeLlmClient,
  params: Anthropic.Messages.MessageCreateParamsNonStreaming,
  probe?: () => boolean | Promise<boolean>
): Promise<Anthropic.Messages.Message> {
  const abort = new AbortController();
  const request = client.create(params, { signal: abort.signal, maxRetries: 0 });
  if (!probe) return request;

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectCancellation!: (error: PlanModeCancelledError) => void;
  const cancellation = new Promise<never>((_resolve, reject) => {
    rejectCancellation = reject;
  });
  const poll = async (): Promise<void> => {
    if (stopped || abort.signal.aborted) return;
    if (await cancellationRequested(probe)) {
      abort.abort(TURN_CANCELLED_ABORT_REASON);
      rejectCancellation(new PlanModeCancelledError());
      return;
    }
    if (!stopped && !abort.signal.aborted) timer = setTimeout(() => void poll(), CANCELLATION_POLL_INTERVAL_MS);
  };
  void poll();

  try {
    // Promise.race installs rejection handlers on both branches. If an
    // injected client ignores AbortSignal and rejects later, it cannot become
    // an unhandled rejection after cancellation has already won the race.
    return await Promise.race([request, cancellation]);
  } finally {
    stopped = true;
    if (timer) clearTimeout(timer);
  }
}

export function defaultClient(): PlanModeLlmClient {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error("Plan mode requires ANTHROPIC_API_KEY / OPENROUTER_API_KEY");
  }
  return {
    create: async (params, options) => {
      const result = await generateStudioModelMessage({
        transport: {
          apiKey,
          ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}),
          maxRetries: options?.maxRetries ?? 0,
        },
        model: String(params.model),
        system: typeof params.system === "string" ? params.system : undefined,
        messages: params.messages as AnthropicLikeMessageParam[],
        tools: (params.tools ?? []) as AnthropicLikeTool[],
        maxTokens: params.max_tokens ?? 2048,
        signal: options?.signal,
      });
      return result.message as unknown as Anthropic.Messages.Message;
    },
  };
}
