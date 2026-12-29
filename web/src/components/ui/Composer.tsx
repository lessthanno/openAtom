import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { hasPromptBody } from "@/lib/agentMentions";
import { MentionInput, type MentionHandle } from "@/components/shared/MentionInput";
import * as React from "react";

// ── Composer ─────────────────────────────────────────────

export interface ComposerProps {
  language?: StudioUiLanguage;
  editorRef?: React.Ref<MentionHandle>;
  onTrigger?: (query: string | null) => void;
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  /** Content rendered left of the textarea (e.g. attach button). */
  leftSlot?: React.ReactNode;
  /** Content rendered in the lower-left footer row (e.g. attach button). */
  bottomLeftSlot?: React.ReactNode;
  /** Replaces the default send button. */
  rightSlot?: React.ReactNode;
  /** Max rows before the textarea scrolls. Default 6. */
  maxRows?: number;
  /** When true, swap Send for a Stop button. */
  generating?: boolean;
  stopLabel?: string;
  /** Required when `generating` is true. */
  onStop?: () => void;
  /** Attachments rendered above the textarea row. */
  attachments?: React.ReactNode;
  /** Hint row below the composer (keyboard shortcut, token count). */
  hint?: React.ReactNode;
}

export function Composer({
  language,
  editorRef,
  onTrigger,
  value,
  onChange,
  onSubmit,
  placeholder = "Type a message…",
  disabled,
  leftSlot,
  bottomLeftSlot,
  rightSlot,
  maxRows = 6,
  generating,
  stopLabel = "Stop generating",
  onStop,
  attachments,
  hint,
}: ComposerProps) {
  const inputDisabled = Boolean(disabled || generating);
  return (
    <div
      aria-disabled={Boolean(disabled) && !generating}
      className="relative flex min-w-0 flex-col gap-1.5 rounded-3xl border border-[#00000006] bg-white px-3 py-2.5 shadow-[0_1px_4px_#16161606] focus-within:border-[#dededb]"
    >
      {attachments && <div className="flex flex-wrap gap-1.5 px-0.5 pt-0.5 pb-1">{attachments}</div>}
      <div className="flex min-w-0 items-start gap-2 [&_.oa-mention-input]:min-h-[59px] [&_.oa-mention-input]:flex-1 [&_.oa-mention-input]:py-0.5 [&_.oa-mention-input]:text-base [&_.oa-mention-input]:leading-[1.55] [&_.oa-mention-input]:text-[var(--text-primary)] [&_.oa-mention-input:empty]:before:text-[#898986] [&_.oa-mention-input[aria-disabled=true]]:text-[var(--text-tertiary)] [&_.oa-mention-input[aria-disabled=true]]:opacity-80">
        {leftSlot && <div className="inline-flex shrink-0 items-center pt-1">{leftSlot}</div>}
        <MentionInput
          ref={editorRef}
          language={language}
          label={language === "zh" ? "给团队发消息" : "Message the team"}
          onTrigger={onTrigger}
          value={value}
          onChange={onChange}
          onSubmit={onSubmit}
          placeholder={placeholder}
          disabled={inputDisabled}
          style={{ maxHeight: 22 * maxRows + 20 }}
        />
      </div>
      <div className="flex items-center justify-end gap-2">
        {generating && onStop ? (
          <button
            type="button"
            onClick={onStop}
            aria-label={stopLabel}
            title={stopLabel}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[#252523] text-white"
          >
            <span aria-hidden className="size-2.5 rounded-sm bg-current" />
          </button>
        ) : (
          (rightSlot ?? (
            <button
              type="button"
              onClick={onSubmit}
              disabled={inputDisabled || !hasPromptBody(value)}
              aria-label={language === "zh" ? "发送" : "Send"}
              className={`inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] ${hasPromptBody(value) && !inputDisabled ? "cursor-pointer bg-[#252523] text-white" : "cursor-not-allowed bg-[#c7c7c5] text-white"}`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 19V5" />
                <path d="M6 11l6-6 6 6" />
              </svg>
            </button>
          ))
        )}
      </div>
      {(bottomLeftSlot || hint) && (
        <div className="absolute bottom-[11px] left-2.5 flex max-w-[calc(100%-65px)] items-center gap-2">
          {bottomLeftSlot && <div className="inline-flex min-w-0 items-center">{bottomLeftSlot}</div>}
          {hint && <div className="inline-flex items-center gap-2 text-[11.5px] text-[var(--text-tertiary)]">{hint}</div>}
        </div>
      )}
    </div>
  );
}
