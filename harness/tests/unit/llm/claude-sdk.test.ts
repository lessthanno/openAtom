import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchAllowedUrl, getOpenRouterGenerationId } from "@/llm/claude-sdk";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("fetchAllowedUrl", () => {
  it("rejects URLs that are not in the allowlist", async () => {
    const result = await fetchAllowedUrl("https://files.example.com/atoms-uploads/test/a.md", new Set(["https://files.example.com/atoms-uploads/test/b.md"]));

    expect(result.isError).toBe(true);
    expect(result.text).toContain("allowlist");
  });

  it("rejects non-HTTPS URLs even when they are allowlisted", async () => {
    const url = "http://files.example.com/atoms-uploads/test/a.md";
    const result = await fetchAllowedUrl(url, new Set([url]));

    expect(result.isError).toBe(true);
    expect(result.text).toContain("https");
  });

  it("truncates long readable text responses", async () => {
    const url = "https://files.example.com/atoms-uploads/test/a.md";
    const body = "a".repeat(210 * 1024);
    globalThis.fetch = vi.fn(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/markdown" },
        })
    ) as typeof fetch;

    const result = await fetchAllowedUrl(url, new Set([url]));

    expect(result.isError).toBe(false);
    expect(result.text).toContain("CONTENT TRUNCATED");
  });

  it("decodes common Chinese text encodings without mojibake", async () => {
    const url = "https://files.example.com/atoms-uploads/test/a.md";
    globalThis.fetch = vi.fn(
      async () =>
        new Response(new Uint8Array([0xb2, 0xe2, 0xca, 0xd4]), {
          status: 200,
          headers: { "content-type": "text/markdown" },
        })
    ) as typeof fetch;

    const result = await fetchAllowedUrl(url, new Set([url]));

    expect(result.isError).toBe(false);
    expect(result.text).toContain("\u6d4b\u8bd5");
  });
});

describe("getOpenRouterGenerationId", () => {
  it("reads the current OpenRouter generation header", () => {
    expect(getOpenRouterGenerationId(new Headers({ "x-generation-id": "gen-current" }))).toBe("gen-current");
  });

  it("falls back to the legacy OpenRouter generation header", () => {
    expect(getOpenRouterGenerationId(new Headers({ "x-openrouter-generation-id": "gen-legacy" }))).toBe("gen-legacy");
  });
});
