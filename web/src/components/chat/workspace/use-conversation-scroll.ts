import { useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { followStudioConversation } from "@/lib/studioConversationScroll";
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

  // Keep the mounted chat and its nested review state while Code or Report
  // is open. Hidden elements report zero metrics, so never sample them.
  const visible = state.chatOpen;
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
      if (!scroller?.clientHeight || !followConversationTailRef.current) {
        programmaticConversationScrollRef.current = false;
        conversationScrollFrameRef.current = null;
        return;
      }
      programmaticConversationScrollRef.current = true;
      followStudioConversation(scroller);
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
    if (!visible || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (content.clientHeight && followConversationTailRef.current) followConversationTail();
    });
    observer.observe(content);
    // Suggestions and the composer can resize the viewport independently of messages.
    if (conversationScrollRef.current) observer.observe(conversationScrollRef.current);
    return () => observer.disconnect();
  }, [followConversationTail, visible]);

  useLayoutEffect(() => {
    if (!visible || initialScrollDoneRef.current) return;
    if (hydratingEditor) return;
    const scroller = conversationScrollRef.current;
    if (!scroller) return;
    if (history.length === 0) return; // wait until history hydrates
    programmaticConversationScrollRef.current = true;
    followStudioConversation(scroller);
    followConversationTailRef.current = true;
    previousConversationScrollTopRef.current = scroller.scrollTop;
    initialScrollDoneRef.current = true;

    // Markdown and restored activity disclosures can finish layout one frame
    // after the history commit. Re-apply once before the user can interact.
    const frame = window.requestAnimationFrame(() => {
      if (!followConversationTailRef.current) {
        programmaticConversationScrollRef.current = false;
        return;
      }
      programmaticConversationScrollRef.current = true;
      followStudioConversation(scroller);
      previousConversationScrollTopRef.current = scroller.scrollTop;
      window.requestAnimationFrame(() => {
        programmaticConversationScrollRef.current = false;
      });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      programmaticConversationScrollRef.current = false;
    };
  }, [history.length, hydratingEditor, visible]);

  /* Subsequent auto-scroll uses intent captured by onScroll before the next
     SSE frame changes scrollHeight. Appending content must not itself disable
     following; only an upward user scroll does. */
  useLayoutEffect(() => {
    if (!initialScrollDoneRef.current || !visible) return;
    const scroller = conversationScrollRef.current;
    if (!scroller) return;
    if (followConversationTailRef.current) {
      programmaticConversationScrollRef.current = true;
      followStudioConversation(scroller);
      previousConversationScrollTopRef.current = scroller.scrollTop;
      window.requestAnimationFrame(() => {
        programmaticConversationScrollRef.current = false;
      });
    }
  }, [history, loading, phase, visible]);

  /* Auto-resize textarea */
  useEffect(() => {
    const el = taRef.current;
    if (!visible || !el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [input, visible]);
  return { followConversationTail };
}
