import { afterEach, describe, expect, it, vi } from "vitest";
// Load the SDK during collection. A slow cold import must not outlive a test and contaminate the next mock.
import { runClaudeSdk } from "../src/llm/claude-sdk";

const streamCalls = vi.hoisted(() => [] as any[]);
const streamFailures = vi.hoisted(() => [] as Array<Error & { status?: number }>);
const blockedStreams = vi.hoisted(() => [] as boolean[]);

vi.mock("../src/llm/genkit-runtime", async () => {
  const actual = await vi.importActual<typeof import("../src/llm/genkit-runtime")>("../src/llm/genkit-runtime");
  return {
    ...actual,
    streamStudioModelMessage: vi.fn(async function* (request: any) {
      streamCalls.push(request);
      if (blockedStreams.shift()) {
        const signal = request.signal as AbortSignal | undefined;
        await new Promise<void>((_resolve, reject) => {
          if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
          signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
        return;
      }
      const failure = streamFailures.shift();
      if (failure) throw failure;
      yield { kind: "token", text: "hello" };
      return {
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: request.model,
          content: [{ type: "text", text: "hello" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        generationId: "gen_1",
      };
    }),
  };
});

describe("runClaudeSdk transport injection", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    streamCalls.length = 0;
    streamFailures.length = 0;
    blockedStreams.length = 0;
    vi.useRealTimers();
  });

  it("uses injected transport without leaking provider env keys", async () => {
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "provider_key_should_not_be_used");
    vi.stubEnv("ANTHROPIC_API_KEY", "provider_key_should_not_be_used");
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://openrouter.ai/api");

    const events = [];
    for await (const event of runClaudeSdk("hi", "system", {
      anthropicTransport: {
        apiKey: "gateway_token",
        baseURL: "http://127.0.0.1:3501/api/llm-gateway",
        defaultHeaders: {
          "x-llm-source": "service_internal",
          "x-llm-user-id": "user_1",
        },
        requestHeaders: {
          "x-request-id": "req_1",
          "x-llm-call-id": "llm_1",
        },
        maxRetries: 0,
      },
    })) {
      events.push(event);
    }

    expect(events).toEqual([
      { kind: "boot", text: "Thinking…" },
      { kind: "token", text: "hello" },
      { kind: "llm_call", generationId: "gen_1" },
    ]);
    expect(streamCalls[0]).toMatchObject({
      transport: {
        apiKey: "gateway_token",
        baseURL: "http://127.0.0.1:3501/api/llm-gateway",
        defaultHeaders: {
          "x-llm-source": "service_internal",
          "x-llm-user-id": "user_1",
        },
        requestHeaders: {
          "x-request-id": "req_1",
          "x-llm-call-id": "llm_1",
        },
        maxRetries: 0,
      },
      model: "anthropic/claude-sonnet-4.6",
    });
    expect(JSON.stringify(streamCalls)).not.toContain("provider_key_should_not_be_used");
  });

  it("does not start a model request when the turn is already cancelled", async () => {
    const consume = async () => {
      for await (const _event of runClaudeSdk("hi", "system", { isCancellationRequested: async () => true })) {
        // A pre-cancelled run must never yield.
      }
    };
    await expect(consume()).rejects.toMatchObject({ reason: "cancelled" });
    expect(streamCalls).toHaveLength(0);
  });

  it("aborts an in-flight model stream when cancellation is requested", async () => {
    vi.useFakeTimers();
    blockedStreams.push(true);
    let cancelled = false;
    const consume = async () => {
      for await (const _event of runClaudeSdk("hi", "system", {
        anthropicTransport: { apiKey: "gateway_token", baseURL: "http://127.0.0.1:3501/api/llm-gateway", maxRetries: 0 },
        isCancellationRequested: async () => cancelled,
      })) {
        // Consume until the cancellation monitor aborts the mocked stream.
      }
    };
    const result = consume();
    const assertion = expect(result).rejects.toMatchObject({ reason: "cancelled" });
    await vi.advanceTimersByTimeAsync(1);
    cancelled = true;
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(streamCalls).toHaveLength(1);
    expect((streamCalls[0].signal as AbortSignal).aborted).toBe(true);
  });

  it("aborts an in-flight image attachment download when cancellation is requested", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    let attachmentSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        attachmentSignal = init?.signal ?? undefined;
        await new Promise<void>((_resolve, reject) => {
          if (attachmentSignal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
          attachmentSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
        throw new Error("unreachable");
      })
    );

    const result = (async () => {
      for await (const _event of runClaudeSdk("inspect this image", "system", {
        anthropicTransport: { apiKey: "gateway_token", baseURL: "http://127.0.0.1:3501/api/llm-gateway", maxRetries: 0 },
        imageAttachments: [{ name: "screen.png", url: "https://example.com/screen.png", contentType: "image/png" }],
        isCancellationRequested: async () => cancelled,
      })) {
        // Consume until cancellation interrupts attachment preparation.
      }
    })();
    const assertion = expect(result).rejects.toMatchObject({ reason: "cancelled" });
    await vi.advanceTimersByTimeAsync(1);
    expect(attachmentSignal).toBeDefined();
    cancelled = true;
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(attachmentSignal?.aborted).toBe(true);
    expect(streamCalls).toHaveLength(0);
  });

  it("aborts an in-flight tool-enabled planner stream when cancellation is requested", async () => {
    vi.useFakeTimers();
    blockedStreams.push(true);
    let cancelled = false;
    const result = (async () => {
      for await (const _event of runClaudeSdk("inspect the attachment", "system", {
        anthropicTransport: { apiKey: "gateway_token", baseURL: "http://127.0.0.1:3501/api/llm-gateway", maxRetries: 0 },
        allowedFetchUrls: ["https://example.com/input.txt"],
        isCancellationRequested: async () => cancelled,
      })) {
        // Consume until the cancellation monitor aborts the tool-enabled stream.
      }
    })();
    const assertion = expect(result).rejects.toMatchObject({ reason: "cancelled" });
    await vi.advanceTimersByTimeAsync(1);
    cancelled = true;
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(streamCalls).toHaveLength(1);
  });

  it("keeps direct provider calls on the configured API key", async () => {
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "direct_provider_key");

    for await (const _event of runClaudeSdk("hi", "system")) {
      // Consume the runner contract; assertions inspect the mocked Genkit stream.
    }

    expect(streamCalls[0].transport.apiKey).toBe("direct_provider_key");
  });

  it("keeps the cacheable system prefix in the Genkit system prompt", async () => {
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "direct_provider_key");
    for await (const _event of runClaudeSdk("hi", "stable prefix\npersona tail", { cacheablePrefix: "stable prefix\n" })) {
      // consume
    }

    expect(streamCalls[0].system).toBe("stable prefix\npersona tail");
  });

  it("retries one transient Gateway stream failure before the first model token", async () => {
    vi.useFakeTimers();
    streamFailures.push(Object.assign(new Error('502 {"error":{"code":"UPSTREAM_PROVIDER_ERROR"}}'), { status: 502 }));

    const eventsPromise = (async () => {
      const events = [];
      for await (const event of runClaudeSdk("hi", "system", {
        anthropicTransport: {
          apiKey: "gateway_token",
          baseURL: "http://127.0.0.1:3501/api/llm-gateway",
          defaultHeaders: {
            "x-llm-source": "service_internal",
            "x-llm-user-id": "user_1",
          },
          maxRetries: 0,
        },
      })) {
        events.push(event);
      }
      return events;
    })();

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(eventsPromise).resolves.toEqual([
      { kind: "boot", text: "Thinking…" },
      { kind: "boot", text: "Retrying model connection…" },
      { kind: "token", text: "hello" },
      { kind: "llm_call", generationId: "gen_1" },
    ]);
    expect(streamCalls).toHaveLength(2);
  });

  it("does not start a retry after cancellation arrives during the retry delay", async () => {
    vi.useFakeTimers();
    streamFailures.push(Object.assign(new Error('502 {"error":{"code":"UPSTREAM_PROVIDER_ERROR"}}'), { status: 502 }));
    let cancelled = false;

    const result = (async () => {
      for await (const _event of runClaudeSdk("hi", "system", {
        anthropicTransport: {
          apiKey: "gateway_token",
          baseURL: "http://127.0.0.1:3501/api/llm-gateway",
        },
        isCancellationRequested: async () => cancelled,
      })) {
        // Consume until cancellation interrupts the retry path.
      }
    })();
    const assertion = expect(result).rejects.toMatchObject({ reason: "cancelled" });
    await vi.advanceTimersByTimeAsync(1);
    cancelled = true;
    await vi.advanceTimersByTimeAsync(1_250);
    await assertion;
    expect(streamCalls).toHaveLength(1);
  });

  it.each([
    [401, "fetch failed", "auth"], [402, "socket hang up", "quota"], [403, "fetch failed", "auth"],
    [429, "fetch failed", "quota"], [503, "no credits", "quota"], [500, "unknown", "generic"],
    [401, "fetch failed", "auth", "cause"], [429, "socket hang up", "quota", "response"],
    [403, "fetch failed", "auth", "error"],
  ] as const)("stops on %s %s without another call", async (status, text, reason, key?: string) => {
    streamFailures.push(Object.assign(new Error(text), key ? { [key]: { status } } : { status }));
    const consume = async () => {
      for await (const _event of runClaudeSdk("hi", "system", {
        anthropicTransport: { apiKey: "fixture", baseURL: "http://127.0.0.1:3501/api/llm-gateway" },
      })) { /* Consume mocked events. */ }
    };
    await expect(consume()).rejects.toMatchObject({ reason });
    expect(streamCalls).toHaveLength(1);
  });
});
