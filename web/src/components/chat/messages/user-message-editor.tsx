import { MentionInput, type MentionHandle } from "@/components/shared/MentionInput";
import { useRef, useEffect } from "react";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

export function UserMessageEditor({
  language = "en",
  originalContent,
  value,
  onChange,
  onCancel,
  onSubmit,
}: {
  language?: StudioUiLanguage;
  originalContent: string;
  value: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const textareaRef = useRef<MentionHandle>(null);
  const zh = language === "zh";
  const label = zh ? "编辑需求" : "Edit request";
  const trimmedValue = value.trim();
  const canSubmit = Boolean(trimmedValue) && trimmedValue !== originalContent.trim();

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
  }, []);
  return (
    <form
      className="x-message-editor"
      aria-label={zh ? "编辑消息" : "Edit message"}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) onSubmit();
      }}
      style={{
        width: "100%",
        minWidth: 0,
        minHeight: 176,
        padding: "16px 16px 14px",
        border: 0,
        borderRadius: 20,
        background: "var(--bg-subtle)",
        boxShadow: "none",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <label htmlFor="studio-message-edit" className="sr-only">
        {label}
      </label>
      <MentionInput
        id="studio-message-edit"
        label={label}
        language={language}
        ref={textareaRef}
        value={value}
        onChange={onChange}
        modifierSubmit
        onEscape={onCancel}
        onSubmit={() => {
          if (canSubmit) onSubmit();
        }}
        style={{
          display: "block",
          width: "100%",
          minHeight: 96,
          maxHeight: 260,
          resize: "none",
          border: 0,
          borderRadius: 0,
          padding: 0,
          outline: "none",
          background: "transparent",
          color: "var(--text-primary)",
          fontFamily: "inherit",
          fontSize: 14.5,
          lineHeight: 1.6,
          letterSpacing: "-0.01em",
          overflowY: "auto",
        }}
      />
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 8,
          marginTop: "auto",
          paddingTop: 12,
        }}
      >
        <div style={{ display: "inline-flex", gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            onClick={onCancel}
            style={{
              minHeight: 40,
              padding: "0 16px",
              border: "1px solid var(--border-default)",
              borderRadius: 999,
              background: "var(--bg-surface)",
              color: "var(--text-primary)",
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {zh ? "取消" : "Cancel"}
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            style={{
              minHeight: 40,
              padding: "0 18px",
              border: 0,
              borderRadius: 999,
              background: canSubmit ? "var(--text-primary)" : "var(--bg-muted)",
              color: canSubmit ? "var(--text-inverse)" : "var(--text-tertiary)",
              cursor: canSubmit ? "pointer" : "not-allowed",
              fontFamily: "inherit",
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            {zh ? "发送" : "Send"}
          </button>
        </div>
      </div>
    </form>
  );
}
