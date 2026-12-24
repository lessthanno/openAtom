import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  appendBoundedToolOutput,
  bindDistributedCancellationToAbortController,
  boundedStudioPriorHistory,
  boundedStudioToolResult,
  createLiveToolOutputEmitter,
  isClaudeProviderUnavailableError,
  isInternalStudioReasoningNarration,
  resolveClaudeAnthropicTransport,
  resolveLiveToolOutputEmitIntervalMs,
  resolveStudioMaxTurns,
  resolveStudioResponseLanguage,
  studioProgressMessage,
  sanitizeLiveToolOutput,
  StudioNoProgressGuard,
  studioPromptCacheRequestPatch,
  shouldUseStudioPromptCache,
} from "@/lib/claude-sdk-runner";
import type { AppRuntimeEnv } from "@/lib/app-runtime";

const env: AppRuntimeEnv = {
  E2B_API_KEY: "e2b_key",
  E2B_TEMPLATE_ID: "tpl_1",
  ANTHROPIC_AUTH_TOKEN: "provider_key",
  ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "anthropic/claude-sonnet-4.6",
  ANTHROPIC_DEFAULT_HAIKU_MODEL: "anthropic/claude-haiku-4.5",
};

describe("resolveClaudeAnthropicTransport", () => {
  it("talks to the configured provider from the service", () => {
    expect(resolveClaudeAnthropicTransport(env)).toEqual({
      apiKey: "provider_key",
      baseURL: "https://openrouter.ai/api",
      defaultHeaders: {},
      retryAttempts: 3,
    });
  });
});

describe("provider failure classification", () => {
  it("treats expired OpenRouter credentials as immediately retryable provider failures", () => {
    expect(isClaudeProviderUnavailableError({ status: 401, message: "API key expired." })).toBe(true);
    expect(isClaudeProviderUnavailableError("authentication_error: invalid_token")).toBe(true);
    expect(isClaudeProviderUnavailableError({ status: 400, message: "invalid request shape" })).toBe(false);
  });
});

describe("appendBoundedToolOutput", () => {
  it("publishes monotonic output revisions for one tool", () => {
    const events: unknown[] = [];
    const emitter = createLiveToolOutputEmitter((event) => events.push(event), "tool-1", "Bash");
    emitter.push("stdout", "first");
    emitter.flush();
    emitter.push("stdout", " second");
    emitter.flush();

    expect(events).toMatchObject([
      { type: "tool_output", toolOutput: { toolUseId: "tool-1", content: "first", outputRevision: 1, sequence: 1 } },
      { type: "tool_output", toolOutput: { toolUseId: "tool-1", content: "first second", outputRevision: 2, sequence: 2 } },
    ]);
  });

  it("keeps a replayable tail snapshot instead of unbounded terminal output", () => {
    expect(appendBoundedToolOutput("abc", "def", 8)).toEqual({ content: "abcdef", truncated: false });
    expect(appendBoundedToolOutput("abcdef", "ghijk", 8)).toEqual({ content: "defghijk", truncated: true });
  });

  it("redacts common credentials before terminal output enters SSE history", () => {
    expect(
      sanitizeLiveToolOutput(
        "\u001b[32mOPENROUTER_API_KEY=sk-secretsecretsecret\u001b[0m\nAuthorization: Bearer abc.def.ghi\nraw sk-ant-api03-secretsecretsecret"
      )
    ).toBe("OPENROUTER_API_KEY=[redacted]\nAuthorization: Bearer [redacted]\nraw [redacted]");
  });

  it("backs off live snapshots so a long-running command does not flood replay history", () => {
    expect(resolveLiveToolOutputEmitIntervalMs(0)).toBe(500);
    expect(resolveLiveToolOutputEmitIntervalMs(59)).toBe(500);
    expect(resolveLiveToolOutputEmitIntervalMs(60)).toBe(2_000);
    expect(resolveLiveToolOutputEmitIntervalMs(299)).toBe(2_000);
    expect(resolveLiveToolOutputEmitIntervalMs(300)).toBe(10_000);
  });
});

describe("distributed model request cancellation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("aborts an in-flight model request when the distributed Stop flag appears", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const isCancellationRequested = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const binding = bindDistributedCancellationToAbortController(controller, isCancellationRequested, 250);
    const modelRequest = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    });
    const rejected = expect(modelRequest).rejects.toMatchObject({ name: "AbortError" });

    await vi.advanceTimersByTimeAsync(250);

    await rejected;
    expect(controller.signal.aborted).toBe(true);
    expect(binding.cancelled()).toBe(true);
    await binding.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans the cancellation poll after a model request completes normally", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const isCancellationRequested = vi.fn().mockResolvedValue(false);
    const binding = bindDistributedCancellationToAbortController(controller, isCancellationRequested, 250);

    await binding.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(controller.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(isCancellationRequested).toHaveBeenCalledTimes(1);
  });
});

describe("paid model context bounds", () => {
  it("enforces per-run turn ceilings for both initial and repair loops", () => {
    expect(resolveStudioMaxTurns(8)).toBe(8);
    expect(resolveStudioMaxTurns(0)).toBe(1);
    expect(resolveStudioMaxTurns(100)).toBe(50);
  });

  it("marks the growing Messages transcript for provider prompt caching", () => {
    expect(studioPromptCacheRequestPatch(true)).toEqual({ cache_control: { type: "ephemeral" } });
    expect(studioPromptCacheRequestPatch(false)).toEqual({});
    expect(shouldUseStudioPromptCache({ baseURL: "https://openrouter.ai/api/v1", usesGateway: false })).toBe(true);
    expect(shouldUseStudioPromptCache({ baseURL: "https://api.anthropic.com", usesGateway: false })).toBe(false);
    expect(shouldUseStudioPromptCache({ baseURL: "http://127.0.0.1:3501/api/llm-gateway", usesGateway: true })).toBe(false);
    const source = readFileSync(resolve(process.cwd(), "src/lib/claude-sdk-runner.ts"), "utf8");
    expect(source).toContain("generateStudioModelMessage");
    expect(source).not.toContain("new Anthropic(");
  });

  it("keeps only a bounded recent history suffix", () => {
    const history = Array.from({ length: 20 }, (_, index) => ({
      role: (index % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `${index}:` + "x".repeat(1_500),
    }));

    const bounded = boundedStudioPriorHistory(history);
    expect(bounded.length).toBeLessThanOrEqual(12);
    expect(bounded.reduce((sum, message) => sum + message.content.length, 0)).toBeLessThanOrEqual(12_000);
    expect(bounded.at(-1)?.content).toContain("19:");
  });

  it("retains useful head and tail context while bounding large file reads", () => {
    const result = boundedStudioToolResult("Read", "HEAD" + "x".repeat(30_000) + "TAIL", 2_000);
    expect(result.length).toBeLessThanOrEqual(2_000);
    expect(result).toContain("HEAD");
    expect(result).toContain("TAIL");
    expect(result).toContain("truncated for model context");
  });

  it("stops a repeated read-only loop but resets after a successful mutation", () => {
    const guard = new StudioNoProgressGuard();
    expect(guard.observe("Read", { file_path: "/home/user/app/a.ts" }, "same", false)).toBeNull();
    expect(guard.observe("Read", { file_path: "/home/user/app/a.ts" }, "same", false)).toBeNull();
    expect(guard.observe("Read", { file_path: "/home/user/app/a.ts" }, "same", false)).toMatch(/same result 3 times/);
    expect(guard.observe("Write", { file_path: "/home/user/app/a.ts" }, "wrote", false)).toBeNull();
    expect(guard.observe("Read", { file_path: "/home/user/app/a.ts" }, "same", false)).toBeNull();
  });

  it("refuses implementation end_turn until a source write lands or continuations are exhausted", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/claude-sdk-runner.ts"), "utf8");
    expect(source).toContain("requireSourceMutation?: boolean");
    expect(source).toContain("studioImplShouldContinueForMissingMutation");
    expect(source).toContain("buildStudioMissingMutationContinuePrompt");
    expect(source).toContain("end_turn without source mutation — continuing");
  });
});

describe("resolveStudioResponseLanguage", () => {
  it("defaults Studio copy to English for a Chinese-dominant instruction even when it contains technical English", () => {
    expect(resolveStudioResponseLanguage("把 globals.css 的背景改成白色，然后检查 build")).toBe("English");
  });

  it("defaults Studio copy to English for a short acknowledgement after Chinese context", () => {
    expect(
      resolveStudioResponseLanguage("ok", [
        { role: "user", content: "请把页面间距调整得更接近 Codex。" },
        { role: "assistant", content: "I will inspect the current layout first." },
      ])
    ).toBe("English");
  });

  it("keeps English conversations in English", () => {
    expect(resolveStudioResponseLanguage("Make the dashboard responsive and verify the build.")).toBe("English");
  });
});

describe("studioProgressMessage", () => {
  it("only exposes Thinking or Working as live wait copy", () => {
    expect(studioProgressMessage("Chinese", "waiting", { elapsedSeconds: 35 })).toBe("Thinking…");
    expect(studioProgressMessage("English", "thinking")).toBe("Thinking…");
    expect(studioProgressMessage("English", "continuing")).toBe("Working…");
    expect(studioProgressMessage("Chinese", "continuing")).toBe("Working…");
  });
});

describe("isInternalStudioReasoningNarration", () => {
  it("recognizes private request analysis without hiding normal progress updates", () => {
    expect(
      isInternalStudioReasoningNarration(
        'The user\'s question is: **"似乎没有可以填写配置的key"** — they want to use a model. The fix: add an API Key Settings panel.'
      )
    ).toBe(true);
    expect(isInternalStudioReasoningNarration("I will first inspect the current model configuration and request path.")).toBe(false);
    expect(isInternalStudioReasoningNarration("Reading the current settings implementation before making changes.")).toBe(false);
  });
});
