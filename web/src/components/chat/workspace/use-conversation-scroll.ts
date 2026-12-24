import { useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { scrollStudioConversationToBottom } from "@/lib/studioConversationScroll";
import type { useSessionState } from "./use-session-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";

export function useConversationScroll(state: ReturnType<typeof useSessionState> & ReturnType<typeof usePreviewState> & ReturnType<typeof useTurnState>) {
  const {
    input,
    loading,
    history,
    phase,
    hydratingEditor,
    taRef,
    conversationScrollRef,
    conversationContentRef,
    followConversationTailRef,
    previousConversationScrollTopRef,
    conversationScrollFrameRef,
    programmaticConversationScrollRef,
  } = state;

  /* First-paint: when the page mounts with restored history (refresh /
     RECENTS click after a build), the scroller MUST already be at the
     bottom before the user sees it — otherwise a long conversation
     opens stuck at the very first message. useLayoutEffect runs before
     paint so the scrollTop assignment is invisible to the user. */
  const initialScrollDoneRef = useRef(false);
  const followConversationTail = useCallback(() => {
    followConversationTailRef.current = true;
    if (conversationScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(conversationScrollFrameRef.current);
    }
    conversationScrollFrameRef.current = window.requestAnimationFrame(() => {
      const scroller = conversationScrollRef.current;
      if (!scroller) {
        conversationScrollFrameRef.current = null;
        return;
      }
      programmaticConversationScrollRef.current = true;
      scrollStudioConversationToBottom(scroller);
      previousConversationScrollTopRef.current = scroller.scrollTop;
      conversationScrollFrameRef.current = window.requestAnimationFrame(() => {
        conversationScrollFrameRef.current = null;
        programmaticConversationScrollRef.current = false;
      });
    });
  }, []);

  useEffect(
    () => () => {
      if (conversationScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(conversationScrollFrameRef.current);
      }
    },
    []
  );

  useEffect(() => {
    const content = conversationContentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followConversationTailRef.current) followConversationTail();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [followConversationTail]);

  useLayoutEffect(() => {
    if (initialScrollDoneRef.current) return;
    if (hydratingEditor) return;
    const scroller = conversationScrollRef.current;
    if (!scroller) return;
    if (history.length === 0) return; // wait until history hydrates
    programmaticConversationScrollRef.current = true;
    scrollStudioConversationToBottom(scroller);
    followConversationTailRef.current = true;
    previousConversationScrollTopRef.current = scroller.scrollTop;
    initialScrollDoneRef.current = true;

    // Markdown and restored activity disclosures can finish layout one frame
    // after the history commit. Re-apply once before the user can interact.
    const frame = window.requestAnimationFrame(() => {
      programmaticConversationScrollRef.current = true;
      scrollStudioConversationToBottom(scroller);
      previousConversationScrollTopRef.current = scroller.scrollTop;
      window.requestAnimationFrame(() => {
        programmaticConversationScrollRef.current = false;
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [history.length, hydratingEditor]);

  /* Subsequent auto-scroll uses intent captured by onScroll before the next
     SSE frame changes scrollHeight. Appending content must not itself disable
     following; only an upward user scroll does. */
  useLayoutEffect(() => {
    if (!initialScrollDoneRef.current) return;
    const scroller = conversationScrollRef.current;
    if (!scroller) return;
    if (followConversationTailRef.current) {
      programmaticConversationScrollRef.current = true;
      scrollStudioConversationToBottom(scroller);
      previousConversationScrollTopRef.current = scroller.scrollTop;
      window.requestAnimationFrame(() => {
        programmaticConversationScrollRef.current = false;
      });
    }
  }, [history, loading, phase]);

  /* Auto-resize textarea */
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [input]);
  return { followConversationTail };
}
