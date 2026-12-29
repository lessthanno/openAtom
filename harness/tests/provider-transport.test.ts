import { afterEach, describe, expect, it, vi } from "vitest";
import { runClaudeSdk } from "../src/llm/claude-sdk";

// Exercise the compat adapter as well as the runner. Mocking Genkit would
// hide any extra HTTP requests made internally by the OpenAI client.
function stream(text: string, stop = true) {
  const chunk = {
    id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 123456, model: "sample",
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: stop ? "stop" : null }],
  };
  return new Response("data: " + JSON.stringify(chunk) + "\n\n" + (stop ? "data: [DONE]\n\n" : ""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function errorResponse(status: number, message: string) {
  return new Response(JSON.stringify({ error: { message } }), {
    status, headers: { "content-type": "application/json" },
  });
}

async function invoke(first: () => Response, received: string[]) {
  const fetch = vi.fn().mockImplementationOnce(first).mockImplementation(() => stream("done"));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "fixture");
  vi.stubEnv("ANTHROPIC_BASE_URL", "https://adapter.invalid/v1");
  for await (const ev of runClaudeSdk("input", "system", { model: "sample" })) {
    if (ev.kind === "token") received.push(ev.text);
  }
}

describe("direct planner transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([401, 402, 403, 429, 500])("does not let the SDK replay HTTP %d", async status => {
    await expect(invoke(() => errorResponse(status, "rejected"), [])).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves billing errors even behind a 503", async () => {
    await expect(invoke(() => errorResponse(503, "insufficient credits"), [])).rejects.toMatchObject({ reason: "quota" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("never replays a response with a generation receipt", async () => {
    await expect(invoke(() => {
      const response = errorResponse(503, "unavailable");
      response.headers.set("x-generation-id", "test-id");
      return response;
    }, [])).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not replay partial output when the finish marker is missing", async () => {
    const received: string[] = [];
    await expect(invoke(() => stream("part", false), received)).rejects.toThrow();
    expect(received).toEqual(["part"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("allows one reconnection before any output on a socket reset", async () => {
    const received: string[] = [];
    await invoke(() => {
      throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    }, received);
    expect(received).toEqual(["done"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
