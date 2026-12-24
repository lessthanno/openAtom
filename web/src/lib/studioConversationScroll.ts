export type StudioConversationScroller = Pick<HTMLElement, "scrollHeight" | "scrollTop">;
export type StudioConversationMetrics = Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">;

const DEFAULT_TAIL_THRESHOLD_PX = 80;

/** Keep the editor refresh path deterministic: restored conversations open at
 * their newest message, independent of wrapper elements around the end marker. */
export function scrollStudioConversationToBottom(scroller: StudioConversationScroller): void {
  scroller.scrollTop = scroller.scrollHeight;
}

/** Decide from the viewport state that existed before the next SSE frame.
 * Keeping this separate prevents newly appended content from making a user
 * who was at the tail look as though they intentionally scrolled away. */
export function isStudioConversationNearBottom(scroller: StudioConversationMetrics, thresholdPx = DEFAULT_TAIL_THRESHOLD_PX): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= thresholdPx;
}

/** Any deliberate upward movement pauses tail following immediately. */
export function shouldPauseStudioConversationFollow({ previousScrollTop, nextScrollTop }: { previousScrollTop: number; nextScrollTop: number }): boolean {
  return nextScrollTop < previousScrollTop - 1;
}

/** Reduce scroll movement and viewport position to one follow-tail decision.
 * Being at the tail always wins: content shrinking (collapsed tool groups)
 * clamps scrollTop upward-looking, and must not look like the user left.
 * A real upward move away from the tail pauses. Following resumes as soon
 * as the viewport is back at the bottom. */
export function nextStudioConversationFollowState({
  previousScrollTop,
  nextScrollTop,
  scrollHeight,
  clientHeight,
  wasFollowing = false,
}: {
  previousScrollTop: number;
  nextScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  wasFollowing?: boolean;
}): boolean {
  if (isStudioConversationNearBottom({ scrollHeight, scrollTop: nextScrollTop, clientHeight })) return true;
  if (shouldPauseStudioConversationFollow({ previousScrollTop, nextScrollTop })) return false;
  return wasFollowing && nextScrollTop >= previousScrollTop - 1;
}
