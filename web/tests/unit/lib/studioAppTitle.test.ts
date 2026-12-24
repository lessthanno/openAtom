import { describe, expect, it } from "vitest";

import { isUntitledStudioAppName, resolveStudioAppTitle, studioAppTitleFromPrompt, UNTITLED_STUDIO_APP_NAME } from "@/lib/studioAppTitle";

describe("studioAppTitle", () => {
  it("uses an explicit app name without retaining role mentions or instructions", () => {
    expect(studioAppTitleFromPrompt("Build a tiny single-user expense ledger named Pocket Ledger. English UI.")).toBe("Pocket Ledger");
    expect(studioAppTitleFromPrompt("@Design Build a tiny app named Chime Log for a bell collector.")).toBe("Chime Log");
    expect(studioAppTitleFromPrompt("Make a web app called “Room for Two” with timers")).toBe("Room for Two");
    expect(studioAppTitleFromPrompt("Create a dashboard named A.B. Use a sidebar.")).toBe("A.B");
  });
  it("keeps the explicit name when reloading an older shortened prompt", () => {
    const sessionTitle = "tiny app named Ink Bench";
    expect(resolveStudioAppTitle({ sessionTitle })).toBe("Ink Bench");
    expect(resolveStudioAppTitle({ builtAgentName: sessionTitle })).toBe("Ink Bench");
    expect(studioAppTitleFromPrompt("A Streetcar Named Desire")).toBe("A Streetcar Named Desire");
  });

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

it("takes a Chinese project name directly from the opening request", () => {
  expect(studioAppTitleFromPrompt("@Design 帮我做一个叫「竹里小账」的记账应用，能保存流水。")).toBe("竹里小账");
  expect(studioAppTitleFromPrompt("做一个名为家庭账本的应用。要能保存")).toBe("家庭账本");
});
