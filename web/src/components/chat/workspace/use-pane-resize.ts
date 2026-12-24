import { useLayoutEffect, useCallback, useRef } from "react";
import {
  STUDIO_CHAT_DEFAULT_WIDTH,
  STUDIO_CHAT_MAX_WIDTH,
  STUDIO_PREVIEW_MIN_WIDTH,
  STUDIO_CHAT_WIDTH_STORAGE_KEY,
  clampStudioChatWidth,
  maxStudioChatWidth,
  nextStudioChatWidthFromKey,
  parseStoredStudioChatWidth,
} from "@/lib/studioPaneResize";
import type { useSessionState } from "./use-session-state";

export function usePaneResize(state: ReturnType<typeof useSessionState>) {
  const { studioRootRef, studioBodyRef, chatWidthRef, resizingChatRef, dragStartXRef, dragStartWidthRef, setChatWidth, setChatMaxWidth } = state;
  const resizableStudioWidth = useCallback(() => Math.max(0, studioBodyRef.current?.clientWidth ?? 0), []);

  // A temporarily narrow browser should not overwrite the preferred desktop width.
  const preferred = useRef(STUDIO_CHAT_DEFAULT_WIDTH);
  const applyChatWidth = useCallback(
    (nextWidth: number, persist = false) => {
      const containerWidth = resizableStudioWidth();
      if (containerWidth <= 0) return;
      const clamped = clampStudioChatWidth(nextWidth, containerWidth);
      chatWidthRef.current = clamped;
      studioRootRef.current?.style.setProperty("--studio-chat-width", `${clamped}px`);
      setChatWidth(clamped);
      setChatMaxWidth(maxStudioChatWidth(containerWidth));
      if (persist) {
        preferred.current = clamped;
        try {
          window.localStorage.setItem(STUDIO_CHAT_WIDTH_STORAGE_KEY, String(clamped));
        } catch {
          // A blocked storage API must not disable pane resizing.
        }
      }
    },
    [resizableStudioWidth]
  );

  useLayoutEffect(() => {
    const body = studioBodyRef.current;
    if (!body) return;

    let initialWidth = STUDIO_CHAT_DEFAULT_WIDTH;
    try {
      initialWidth = parseStoredStudioChatWidth(window.localStorage.getItem(STUDIO_CHAT_WIDTH_STORAGE_KEY), STUDIO_CHAT_MAX_WIDTH + STUDIO_PREVIEW_MIN_WIDTH);
    } catch {
      initialWidth = STUDIO_CHAT_DEFAULT_WIDTH;
    }
    preferred.current = initialWidth;
    applyChatWidth(initialWidth);

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!resizingChatRef.current) applyChatWidth(preferred.current);
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [applyChatWidth, resizableStudioWidth]);

  const finishChatResize = useCallback(
    (target?: HTMLButtonElement, pointerId?: number) => {
      if (!resizingChatRef.current) return;
      resizingChatRef.current = false;
      studioRootRef.current?.classList.remove("is-resizing");
      if (target && pointerId !== undefined && target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
      applyChatWidth(chatWidthRef.current, true);
    },
    [applyChatWidth]
  );

  const handleChatResizePointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || window.innerWidth < 1025) return;
    event.preventDefault();
    resizingChatRef.current = true;
    dragStartXRef.current = event.clientX;
    dragStartWidthRef.current = chatWidthRef.current;
    studioRootRef.current?.classList.add("is-resizing");
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const handleChatResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (!resizingChatRef.current) return;
      const containerWidth = resizableStudioWidth();
      const nextWidth = clampStudioChatWidth(dragStartWidthRef.current + event.clientX - dragStartXRef.current, containerWidth);
      chatWidthRef.current = nextWidth;
      studioRootRef.current?.style.setProperty("--studio-chat-width", `${nextWidth}px`);
      event.currentTarget.setAttribute("aria-valuenow", String(nextWidth));
    },
    [resizableStudioWidth]
  );

  const handleChatResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      const containerWidth = resizableStudioWidth();
      const nextWidth = nextStudioChatWidthFromKey(chatWidthRef.current, event.key, event.shiftKey, containerWidth);
      if (nextWidth === null) return;
      event.preventDefault();
      applyChatWidth(nextWidth, true);
    },
    [applyChatWidth, resizableStudioWidth]
  );
  return { applyChatWidth, finishChatResize, handleChatResizePointerDown, handleChatResizePointerMove, handleChatResizeKeyDown };
}
