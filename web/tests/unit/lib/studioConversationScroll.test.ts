import { describe, expect, it } from "vitest";

import {
  isStudioConversationNearBottom,
  nextStudioConversationFollowState,
  scrollStudioConversationToBottom,
  shouldPauseStudioConversationFollow,
} from "@/lib/studioConversationScroll";

describe("Studio conversation initial scroll", () => {
  it("positions restored history at its newest message", () => {
    const scroller = { scrollHeight: 2_480, scrollTop: 0 };

    scrollStudioConversationToBottom(scroller);

    expect(scroller.scrollTop).toBe(2_480);
  });

  it("keeps following when the viewport was already at the tail before new SSE content arrives", () => {
    expect(isStudioConversationNearBottom({ scrollHeight: 1_000, scrollTop: 600, clientHeight: 400 })).toBe(true);
  });

  it("pauses immediately when the user scrolls upward", () => {
    expect(shouldPauseStudioConversationFollow({ previousScrollTop: 600, nextScrollTop: 598 })).toBe(true);
    expect(shouldPauseStudioConversationFollow({ previousScrollTop: 598, nextScrollTop: 640 })).toBe(false);
  });

  it("keeps following when content shrinks while the viewport stays at the tail", () => {
    expect(
      nextStudioConversationFollowState({
        previousScrollTop: 1_000,
        nextScrollTop: 800,
        scrollHeight: 1_200,
        clientHeight: 400,
        wasFollowing: true,
      })
    ).toBe(true);
  });

  it("respects a short deliberate scroll up even near the bottom", () => {
    expect(nextStudioConversationFollowState({ previousScrollTop: 800, nextScrollTop: 789.5, scrollHeight: 1200, clientHeight: 400, wasFollowing: true })).toBe(false);
  });

  it("resumes following only after the user returns to the bottom", () => {
    expect(nextStudioConversationFollowState({ previousScrollTop: 600, nextScrollTop: 420, scrollHeight: 1_200, clientHeight: 400 })).toBe(false);
    expect(nextStudioConversationFollowState({ previousScrollTop: 420, nextScrollTop: 800, scrollHeight: 1_200, clientHeight: 400 })).toBe(true);
  });

  it("keeps following when SSE growth leaves the previous tail behind", () => {
    expect(
      nextStudioConversationFollowState({
        previousScrollTop: 600,
        nextScrollTop: 600,
        scrollHeight: 1_400,
        clientHeight: 400,
        wasFollowing: true,
      })
    ).toBe(true);
  });

  it("respects a short deliberate scroll up even near the bottom", () => {
    expect(nextStudioConversationFollowState({ previousScrollTop: 800, nextScrollTop: 789.5, scrollHeight: 1200, clientHeight: 400, wasFollowing: true })).toBe(false);
  });

  it("resumes following once the user scrolls back to the bottom after leaving it", () => {
    expect(
      nextStudioConversationFollowState({
        previousScrollTop: 200,
        nextScrollTop: 1_000,
        scrollHeight: 1_080,
        clientHeight: 80,
        wasFollowing: false,
      })
    ).toBe(true);
  });
});
