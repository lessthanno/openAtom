import { describe, expect, it } from "vitest";
import {
  STUDIO_CHAT_DEFAULT_WIDTH,
  STUDIO_CHAT_MIN_WIDTH,
  STUDIO_CHAT_WIDTH_STORAGE_KEY,
  clampStudioChatWidth,
  maxStudioChatWidth,
  nextStudioChatWidthFromKey,
  parseStoredStudioChatWidth,
} from "../../../src/lib/studioPaneResize";

describe("studio pane resize constraints", () => {
  it("keeps the conversation pane inside desktop bounds while reserving preview space", () => {
    expect(clampStudioChatWidth(250, 1440)).toBe(320);
    expect(clampStudioChatWidth(520, 1440)).toBe(520);
    expect(clampStudioChatWidth(900, 1440)).toBe(720);
    expect(clampStudioChatWidth(420, 900)).toBe(420);
    expect(clampStudioChatWidth(Number.NaN, 700)).toBe(320);
  });

  it("normalizes persisted widths", () => {
    expect(parseStoredStudioChatWidth(null, 1440)).toBe(500);
    expect(parseStoredStudioChatWidth("512", 1440)).toBe(512);
    expect(parseStoredStudioChatWidth("not-a-number", 1440)).toBe(STUDIO_CHAT_DEFAULT_WIDTH);
    expect(parseStoredStudioChatWidth(null, 700)).toBe(STUDIO_CHAT_MIN_WIDTH);
    expect(STUDIO_CHAT_WIDTH_STORAGE_KEY).toBe("atoms:studio-chat-width:v2");
  });

  it("supports fine and coarse keyboard resizing plus edge shortcuts", () => {
    expect(nextStudioChatWidthFromKey(420, "ArrowRight", false, 1440)).toBe(436);
    expect(nextStudioChatWidthFromKey(420, "ArrowLeft", true, 1440)).toBe(372);
    expect(nextStudioChatWidthFromKey(420, "Home", false, 1440)).toBe(320);
    expect(nextStudioChatWidthFromKey(420, "End", false, 1440)).toBe(720);
    expect(nextStudioChatWidthFromKey(420, "Escape", false, 1440)).toBeNull();
  });

  it("adapts the maximum width to preserve the preview pane", () => {
    expect(maxStudioChatWidth(1440)).toBe(720);
    expect(maxStudioChatWidth(960)).toBe(480);
    expect(maxStudioChatWidth(700)).toBe(320);
  });
});
