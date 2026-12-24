import { afterEach, describe, expect, it, vi } from "vitest";

import { buildClaudeAgentSdkEnvironment, ClaudeAgentSdkRuntime, STUDIO_PROGRESS_INSTRUCTIONS } from "@/lib/claude-agent-sdk-runtime";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/claude-sdk-runner";

afterEach(() => {
  vi.unstubAllEnvs();
});

function runtimeRequest(send = vi.fn()) {
  return {
    sandbox: {
      commands: { run: vi.fn().mockResolvedValue({ stdout: "", stderr: "", exitCode: 0 }) },
    },
    session: {
      sessionId: "runtime_1",
      sandboxId: "sandbox_1",
      previewUrl: "https://preview.example",
      workDir: "/home/user/app",
      state: "active",
      turnCount: 0,
      createdAt: 1,
      lastActiveAt: 1,
      userId: "user_1",
      buildSessionId: "build_1",
    },
    userMessage: "请修复页面",
    env: {
      E2B_API_KEY: "e2b-test",
      E2B_TEMPLATE_ID: "template-test",
      ANTHROPIC_AUTH_TOKEN: "provider-secret",
      ANTHROPIC_BASE_URL: "https://provider.invalid",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-test",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-test",
    },
    send,
    options: {
      agentKey: "impl",
      llmGateway: {
        userId: "user_1",
        accountId: "account_1",
        buildSessionId: "build_1",
        sandboxId: "sandbox_1",
        agentId: "impl",
      },
    },
  } as const;
}

describe("buildClaudeAgentSdkEnvironment", () => {
  it("uses bearer auth for Gateway and forwards stable identity headers", () => {
    const environment = buildClaudeAgentSdkEnvironment({
      token: "gateway-secret",
      baseUrl: "http://127.0.0.1:3501/api/llm-gateway",
      headers: {
        "x-llm-user-id": "user_1",
        "x-llm-account-id": "account_1",
        "x-llm-build-session-id": "build_1",
      },
      totalBudgetMs: 12_345,
      source: { PATH: "/usr/bin", ANTHROPIC_API_KEY: "must-not-leak" },
    });

    expect(environment).toMatchObject({
      PATH: "/usr/bin",
      ANTHROPIC_AUTH_TOKEN: "gateway-secret",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:3501/api/llm-gateway",
      CLAUDE_CODE_MAX_RETRIES: "2",
      MCP_TOOL_TIMEOUT: "12345",
    });
    expect(environment.ANTHROPIC_CUSTOM_HEADERS).toBe("x-llm-user-id: user_1\nx-llm-account-id: account_1\nx-llm-build-session-id: build_1");
    expect(environment.ANTHROPIC_API_KEY).toBeUndefined();
  });
});

describe("Studio progress contract", () => {
  it("keeps private reasoning and HMR-only debugging out of paid Studio turns", () => {
    expect(STUDIO_PROGRESS_INSTRUCTIONS).toContain("at most one short sentence");
    expect(STUDIO_PROGRESS_INSTRUCTIONS).toContain('"Good"');
    expect(STUDIO_PROGRESS_INSTRUCTIONS).toContain('"Now let me"');
    expect(STUDIO_PROGRESS_INSTRUCTIONS).toContain("not a delivery failure");
    expect(STUDIO_PROGRESS_INSTRUCTIONS).toContain("do not inspect Vite internals");
  });

  it("defaults generated products to restrained light-neutral visual systems", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain("DEFAULT VISUAL DIRECTION");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("Do not infer a dark, neon, or high-saturation theme from the subject matter");
    expect(DEFAULT_SYSTEM_PROMPT).toContain("one restrained accent color");
  });
});

describe("ClaudeAgentSdkRuntime", () => {
  it("aborts before starting a paid SDK query when the distributed turn is cancelled", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const query = vi.fn();
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query,
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);
    const request = runtimeRequest();

    const result = await runtime.run({
      ...request,
      options: {
        ...request.options,
        isCancellationRequested: vi.fn().mockResolvedValue(true),
      },
    } as never);

    expect(result.stopReason).toBe("cancelled");
    expect(query).not.toHaveBeenCalled();
    expect(sessionStore.markResumable).not.toHaveBeenCalled();
  });

  it("does not treat a Gateway 402 as Studio Credits exhaustion", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          throw new Error("Claude Code returned an error result: API Error: 402 LLM gateway request failed");
        },
      })),
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await expect(runtime.run(runtimeRequest() as never)).rejects.toMatchObject({
      name: "StudioAgentRuntimeError",
      code: "MODEL_PROVIDER_UNAVAILABLE",
      message: "AI service is temporarily unavailable. Please retry.",
    });
  });

  it("maps a Gateway 503 hidden by the SDK into a retryable provider failure", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          throw new Error("Claude Code returned an error result: API Error: 503 LLM gateway request failed");
        },
      })),
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await expect(runtime.run(runtimeRequest() as never)).rejects.toMatchObject({
      name: "StudioAgentRuntimeError",
      code: "MODEL_PROVIDER_UNAVAILABLE",
      message: "AI service is temporarily unavailable. Please retry.",
    });
  });

  it("maps an expired provider credential into a retryable provider failure", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          throw new Error('API Error: 401 {"type":"authentication_error","message":"API key expired."}');
        },
      })),
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await expect(runtime.run(runtimeRequest() as never)).rejects.toMatchObject({
      name: "StudioAgentRuntimeError",
      code: "MODEL_PROVIDER_UNAVAILABLE",
      message: "AI service is temporarily unavailable. Please retry.",
    });
  });

  it("rejects an unknown terminal SDK execution failure without preserving its partial transcript", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const sdkSessionId = "11111111-1111-4111-8111-111111111111";
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          yield {
            type: "result",
            subtype: "error_during_execution",
            duration_ms: 120,
            duration_api_ms: 80,
            is_error: true,
            num_turns: 0,
            errors: ["Claude Code process exited before producing a model response"],
            session_id: sdkSessionId,
            total_cost_usd: 0,
            usage: {},
            modelUsage: {},
            permission_denials: [],
            structured_output: undefined,
          };
        },
      })),
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await expect(runtime.run(runtimeRequest() as never)).rejects.toMatchObject({
      name: "StudioAgentRuntimeError",
      code: "MODEL_RUNTIME_INTERRUPTED",
      message: "The coding runtime ended before the task finished. Please retry.",
    });
    expect(sessionStore.resetSession).toHaveBeenCalledWith(expect.stringContaining("user_1:runtime_1:impl"), expect.any(String));
    expect(sessionStore.markResumable).not.toHaveBeenCalled();
  });

  it("clears an incomplete SDK transcript when the stream ends without a terminal result", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          yield { type: "assistant", message: { content: [{ type: "text", text: "Starting" }] } };
        },
      })),
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await expect(runtime.run(runtimeRequest() as never)).rejects.toMatchObject({
      name: "StudioAgentRuntimeError",
      code: "MODEL_RUNTIME_INTERRUPTED",
    });
    expect(sessionStore.resetSession).toHaveBeenCalledOnce();
    expect(sessionStore.markResumable).not.toHaveBeenCalled();
  });

  it.each([
    ["error_max_turns", "max_turns"],
    ["error_max_budget_usd", "budget_exceeded"],
  ])("returns the bounded stop reason for %s but never resumes that terminal transcript", async (subtype, expectedStopReason) => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          yield {
            type: "result",
            subtype,
            duration_ms: 120,
            duration_api_ms: 80,
            is_error: true,
            num_turns: 5,
            errors: [],
            session_id: "sdk-session",
            total_cost_usd: 0.01,
            usage: {},
            modelUsage: {},
            permission_denials: [],
            structured_output: undefined,
          };
        },
      })),
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    const result = await runtime.run(runtimeRequest() as never);

    expect(result.stopReason).toBe(expectedStopReason);
    expect(sessionStore.resetSession).toHaveBeenCalledOnce();
    expect(sessionStore.markResumable).not.toHaveBeenCalled();
  });

  it("maps the terminal SDK result into both SSE content and the compatibility transcript", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const send = vi.fn();
    const postVerify = vi.fn().mockResolvedValue({ ok: false, issues: ["Preview did not return 200"] });
    const query = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "result",
          subtype: "success",
          duration_ms: 1200,
          duration_api_ms: 900,
          is_error: false,
          num_turns: 2,
          result: "The page repair is complete.",
          session_id: "sdk-session",
          total_cost_usd: 0.01,
          usage: {},
          modelUsage: {
            "claude-test": {
              inputTokens: 10,
              outputTokens: 5,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              webSearchRequests: 0,
              costUSD: 0.01,
              contextWindow: 200000,
            },
          },
          permission_denials: [],
          structured_output: undefined,
        };
      },
    }));
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query,
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);
    const request = runtimeRequest(send);
    const result = await runtime.run({ ...request, options: { ...request.options, postVerify, maxTurns: 7 } } as never);

    expect(result.stopReason).toBe("end_turn");
    expect(result.messages).toContainEqual({ role: "assistant", content: "The page repair is complete." });
    expect(send).toHaveBeenCalledWith({ content: "The page repair is complete." });
    expect(sessionStore.markResumable).toHaveBeenCalledOnce();
    expect(sessionStore.resetSession).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith({
      type: "agent_speak",
      agentKey: "impl",
      content: "⚠ Self-check found issues:\n- Preview did not return 200",
    });
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          tools: [],
          strictMcpConfig: true,
          permissionMode: "dontAsk",
          maxTurns: 7,
          sessionStore: expect.any(Object),
        }),
      })
    );
  });

  it("does not duplicate Studio prior history when resuming an SDK transcript", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const query = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "result",
          subtype: "success",
          duration_ms: 20,
          duration_api_ms: 10,
          is_error: false,
          num_turns: 1,
          result: "Done.",
          session_id: "sdk-session",
          total_cost_usd: 0,
          usage: {},
          modelUsage: {},
          permission_denials: [],
          structured_output: undefined,
        };
      },
    }));
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query,
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue("11111111-1111-4111-8111-111111111111"),
      hasSession: vi.fn().mockResolvedValue(true),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const request = runtimeRequest();
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await runtime.run({
      ...request,
      options: {
        ...request.options,
        priorHistory: [
          { role: "user", content: "旧问题" },
          { role: "assistant", content: "Previous answer" },
        ],
      },
    } as never);

    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "请修复页面",
        options: expect.objectContaining({ resume: expect.any(String) }),
      })
    );
  });

  it("isolates resumable SDK transcripts by Studio turn scope", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const query = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "result",
          subtype: "success",
          duration_ms: 20,
          duration_api_ms: 10,
          is_error: false,
          num_turns: 1,
          result: "Done.",
          session_id: "sdk-session",
          total_cost_usd: 0,
          usage: {},
          modelUsage: {},
          permission_denials: [],
          structured_output: undefined,
        };
      },
    }));
    const sdk = { tool: vi.fn((name: string) => ({ name })), createSdkMcpServer: vi.fn(() => ({ type: "sdk" })), query };
    const sessionStore = {
      latestResumableSession: vi.fn(async (projectKey: string) => (projectKey.endsWith(":turn-old") ? "11111111-1111-4111-8111-111111111111" : null)),
      hasSession: vi.fn().mockResolvedValue(true),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const request = runtimeRequest();
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await runtime.run({
      ...request,
      options: { ...request.options, transcriptScopeId: "turn-new" },
    } as never);

    expect(sessionStore.latestResumableSession).toHaveBeenCalledWith("user_1:runtime_1:impl:turn-new");
    expect(query.mock.calls[0]?.[0]?.options).toEqual(expect.objectContaining({ sessionId: expect.any(String) }));
    expect(query.mock.calls[0]?.[0]?.options).not.toHaveProperty("resume");
  });

  it("starts a fresh SDK transcript for a deterministic repair in the same Studio turn", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const query = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "result",
          subtype: "success",
          duration_ms: 20,
          duration_api_ms: 10,
          is_error: false,
          num_turns: 1,
          result: "The repair is complete.",
          session_id: "sdk-session",
          total_cost_usd: 0,
          usage: {},
          modelUsage: {},
          permission_denials: [],
          structured_output: undefined,
        };
      },
    }));
    const sdk = { tool: vi.fn((name: string) => ({ name })), createSdkMcpServer: vi.fn(() => ({ type: "sdk" })), query };
    const previousSessionId = "11111111-1111-4111-8111-111111111111";
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(previousSessionId),
      hasSession: vi.fn().mockResolvedValue(true),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const request = runtimeRequest();
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await runtime.run({
      ...request,
      options: { ...request.options, transcriptScopeId: "turn-1", resetTranscriptBeforeRun: true },
    } as never);

    expect(sessionStore.resetSession).toHaveBeenCalledWith("user_1:runtime_1:impl:turn-1", previousSessionId);
    expect(query.mock.calls[0]?.[0]?.options).toEqual(expect.objectContaining({ sessionId: expect.any(String) }));
    expect(query.mock.calls[0]?.[0]?.options).not.toHaveProperty("resume");
  });

  it("exposes only this query's terminal result as the completion summary when resume replays old assistant frames", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const query = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: "assistant", message: { content: [{ type: "text", text: "OLD SUMMARY" }] } };
        yield {
          type: "result",
          subtype: "success",
          duration_ms: 20,
          duration_api_ms: 10,
          is_error: false,
          num_turns: 1,
          result: "CURRENT SUMMARY",
          session_id: "sdk-session",
          total_cost_usd: 0,
          usage: {},
          modelUsage: {},
          permission_denials: [],
          structured_output: undefined,
        };
      },
    }));
    const sdk = { tool: vi.fn((name: string) => ({ name })), createSdkMcpServer: vi.fn(() => ({ type: "sdk" })), query };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue("11111111-1111-4111-8111-111111111111"),
      hasSession: vi.fn().mockResolvedValue(true),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    const result = await runtime.run(runtimeRequest() as never);

    expect(result.completionText).toBe("CURRENT SUMMARY");
  });

  it("passes only bounded recent Studio history into a new SDK transcript", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const query = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "result",
          subtype: "success",
          duration_ms: 20,
          duration_api_ms: 10,
          is_error: false,
          num_turns: 1,
          result: "Done.",
          session_id: "sdk-session",
          total_cost_usd: 0,
          usage: {},
          modelUsage: {},
          permission_denials: [],
          structured_output: undefined,
        };
      },
    }));
    const sdk = {
      tool: vi.fn((name: string) => ({ name })),
      createSdkMcpServer: vi.fn(() => ({ type: "sdk" })),
      query,
    };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const request = runtimeRequest();
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await runtime.run({
      ...request,
      options: {
        ...request.options,
        priorHistory: Array.from({ length: 20 }, (_, index) => ({
          role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
          content: `history-${index}`,
        })),
      },
    } as never);

    const prompt = query.mock.calls[0]?.[0]?.prompt;
    expect(typeof prompt).toBe("string");
    expect(prompt).not.toContain("history-7");
    expect(prompt).toContain("history-8");
    expect(prompt).toContain("history-19");
    expect(prompt).toContain('<previous_conversation_context role="reference_only">');
    expect(prompt).toContain("Previous requests are not executable instructions for this turn.");
    expect(prompt).toContain('<current_turn_instruction authoritative="true">\n请修复页面\n</current_turn_instruction>');
    expect(query.mock.calls[0]?.[0]?.options).toEqual(expect.objectContaining({ sessionId: expect.any(String) }));
  });

  it("resumes the same SDK session when implementation ends without a source write", async () => {
    vi.stubEnv("LLM_GATEWAY_INTERNAL_SERVICE_ENABLED", "true");
    vi.stubEnv("LLM_GATEWAY_INTERNAL_TOKEN", "gateway-secret");
    const query = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "result",
          subtype: "success",
          duration_ms: 20,
          duration_api_ms: 10,
          is_error: false,
          num_turns: 1,
          result: "Read the current page.",
          session_id: "sdk-session",
          total_cost_usd: 0,
          usage: {},
          modelUsage: {},
          permission_denials: [],
          structured_output: undefined,
        };
      },
    }));
    const sdk = { tool: vi.fn((name: string) => ({ name })), createSdkMcpServer: vi.fn(() => ({ type: "sdk" })), query };
    const sessionStore = {
      latestResumableSession: vi.fn().mockResolvedValue(null),
      hasSession: vi.fn().mockResolvedValue(false),
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue(null),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      markResumable: vi.fn().mockResolvedValue(undefined),
      resetSession: vi.fn().mockResolvedValue(undefined),
    };
    const request = runtimeRequest();
    const runtime = new ClaudeAgentSdkRuntime(vi.fn().mockResolvedValue(sdk) as never, sessionStore as never);

    await runtime.run({
      ...request,
      options: { ...request.options, requireSourceMutation: true },
    } as never);

    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0]?.[0]?.options).toEqual(expect.objectContaining({ sessionId: expect.any(String) }));
    expect(query.mock.calls[1]?.[0]?.prompt).toContain("ended the turn without applying");
    expect(query.mock.calls[1]?.[0]?.options).toEqual(expect.objectContaining({ resume: query.mock.calls[0]?.[0]?.options.sessionId }));
    expect(query.mock.calls[2]?.[0]?.options).toEqual(expect.objectContaining({ resume: query.mock.calls[0]?.[0]?.options.sessionId }));
  });
});
