import { describe, expect, it } from "vitest";

import { resolveOpenAiCompatibleBaseUrl } from "@/llm/genkit-runtime";

describe("resolveOpenAiCompatibleBaseUrl", () => {
  it("maps the OpenRouter Anthropic base URL to the OpenAI-compatible endpoint", () => {
    expect(resolveOpenAiCompatibleBaseUrl("https://openrouter.ai/api")).toBe("https://openrouter.ai/api/v1");
  });

  it("keeps an already compatible OpenRouter URL", () => {
    expect(resolveOpenAiCompatibleBaseUrl("https://openrouter.ai/api/v1")).toBe("https://openrouter.ai/api/v1");
  });
});
