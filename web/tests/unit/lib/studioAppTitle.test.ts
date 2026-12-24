import { describe, expect, it } from "vitest";

import { isUntitledStudioAppName, resolveStudioAppTitle, studioAppTitleFromPrompt, UNTITLED_STUDIO_APP_NAME } from "@/lib/studioAppTitle";

describe("studioAppTitle", () => {
  it("uses the first user prompt instead of the placeholder name", () => {
    expect(isUntitledStudioAppName("untitled — Agent")).toBe(true);
    expect(studioAppTitleFromPrompt("给我一个BTC价格走势图，我想看下今天价格")).toBe("给我一个BTC价格走势图，我想看下今天价格");
    expect(
      resolveStudioAppTitle({
        builtAgentName: UNTITLED_STUDIO_APP_NAME,
        sessionTitle: "New web chat",
        firstUserPrompt: "给我一个BTC价格走势图，我想看下今天价格",
      })
    ).toBe("给我一个BTC价格走势图，我想看下今天价格");
  });

  it("prefers a real built-agent name over the session or prompt", () => {
    expect(
      resolveStudioAppTitle({
        builtAgentName: "BTC Pulse",
        sessionTitle: "给我一个BTC价格走势图",
        firstUserPrompt: "ignore me",
      })
    ).toBe("BTC Pulse");
  });
});
