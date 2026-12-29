"use client";
import * as React from "react";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

// ── StreamingCursor ──────────────────────────────────────
// Inline blinking block — Claude/Grok-style "model is still typing" signal
// pinned to the trailing edge of streaming markdown content.

export function StreamingCursor() {
  return (
    <span
      className="x-streaming-cursor"
      aria-hidden
      style={{
        display: "inline-block",
        width: "0.55em",
        height: "1em",
        marginLeft: 2,
        verticalAlign: "-0.12em",
        background: "currentColor",
        opacity: 0.65,
        animation: "x-streamcursor 1s steps(2, jump-none) infinite",
        borderRadius: 1,
      }}
    >
      <style>{`@keyframes x-streamcursor { 0%, 49% { opacity: 0.65 } 50%, 100% { opacity: 0 } }`}</style>
    </span>
  );
}

// ── MessageActions ───────────────────────────────────────

export interface MessageActionsProps {
  language?: StudioUiLanguage;
  onCopy?: () => void;
  onRegenerate?: () => void;
  onLike?: () => void;
  onDislike?: () => void;
  /** User-side actions — "Edit this turn" reopens the composer pre-filled. */
  onEdit?: () => void;
  /** Custom actions appended after the standard set. */
  extra?: React.ReactNode;
  liked?: boolean | null;
}

export function MessageActions({ onCopy, onRegenerate, onLike, onDislike, onEdit, extra, liked = null, language = "en" }: MessageActionsProps) {
  const zh = language === "zh";
  const [copied, setCopied] = React.useState(false);
  const handleCopy = () => {
    onCopy?.();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };
  return (
    <div className="mt-0.5 inline-flex items-center gap-0.5 p-0.5">
      {onCopy && (
        <ActionBtn label={zh ? copied ? "已复制" : "复制" : copied ? "Copied" : "Copy"} onClick={handleCopy}>
          {copied ? (
            "✓"
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          )}
        </ActionBtn>
      )}
      {onEdit && (
        <ActionBtn label={zh ? "编辑消息" : "Edit message"} onClick={onEdit}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
        </ActionBtn>
      )}
      {onRegenerate && (
        <ActionBtn label={zh ? "重新生成" : "Regenerate"} onClick={onRegenerate}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="23 4 23 10 17 10" />
            <polyline points="1 20 1 14 7 14" />
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
          </svg>
        </ActionBtn>
      )}
      {onLike && (
        <ActionBtn label={zh ? "有帮助" : "Helpful"} onClick={onLike} active={liked === true}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill={liked === true ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
          </svg>
        </ActionBtn>
      )}
      {onDislike && (
        <ActionBtn label={zh ? "没有帮助" : "Not helpful"} onClick={onDislike} active={liked === false}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill={liked === false ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zM17 2h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3" />
          </svg>
        </ActionBtn>
      )}
      {extra}
    </div>
  );
}

function ActionBtn({ label, onClick, active, children }: { label: string; onClick: () => void; active?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`inline-grid size-[26px] cursor-pointer place-items-center rounded-md border-0 transition-colors duration-[120ms] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] pointer-coarse:size-9 ${
        active ? "bg-[var(--bg-subtle)] text-[var(--brand)]" : "bg-transparent text-[var(--text-tertiary)]"
      }`}
    >
      {children}
    </button>
  );
}

// ── MessageList ──────────────────────────────────────────

export interface MessageListProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Auto-scroll to bottom when content changes. */
  autoScroll?: boolean;
  /** Children count — used as the autoScroll trigger. */
  itemCount?: number;
}

export const MessageList = React.forwardRef<HTMLDivElement, MessageListProps>(
  ({ autoScroll = true, itemCount, children, className = "", style, ...rest }, ref) => {
    const innerRef = React.useRef<HTMLDivElement | null>(null);
    // "Sticky bottom" — only auto-scroll when the user is ALREADY parked at
    // (or very near) the bottom. The moment they scroll up to read an older
    // message, we stop dragging the viewport back down. Resumes automatically
    // the next time they scroll back into the sticky zone. Matches Claude /
    // Cursor / Grok behavior.
    const stickyRef = React.useRef<boolean>(true);
    React.useImperativeHandle(ref, () => innerRef.current!, []);

    React.useEffect(() => {
      const el = innerRef.current;
      if (!el) return;
      const handler = () => {
        // 80px threshold ≈ one message bubble; forgiving enough that tiny
        // wheel nudges don't disable autoscroll.
        const distance = el.scrollHeight - (el.scrollTop + el.clientHeight);
        stickyRef.current = distance < 80;
      };
      el.addEventListener("scroll", handler, { passive: true });
      return () => el.removeEventListener("scroll", handler);
    }, []);

    React.useEffect(() => {
      if (!autoScroll || !innerRef.current) return;
      if (!stickyRef.current) return;
      innerRef.current.scrollTop = innerRef.current.scrollHeight;
    }, [autoScroll, itemCount]);
    return (
      <div
        ref={innerRef}
        className={className}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          ...style,
        }}
        {...rest}
      >
        {children}
      </div>
    );
  }
);

MessageList.displayName = "MessageList";

export type { FilePreviewCardProps } from "./FilePreviewCard";
export { FilePreviewCard } from "./FilePreviewCard";
export type { ComposerProps } from "./Composer";
export { Composer } from "./Composer";
