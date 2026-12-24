import * as React from "react";

// ── FilePreviewCard ──────────────────────────────────────
// Compact collapsed-by-default card for a structured file (YAML / JSON /
// SKILL.md / TOML). Used when the model emits something that's too long to
// sit inline in a chat bubble. Rules, derived from how Claude / ChatGPT /
// v0 handle this:
//   · default view: filename + language pill + size meta + Copy — no body
//   · expand inline up to `maxHeight` (default 320px) so the chat flow
//     isn't hijacked by a 200-line SKILL.md
//   · optional `onOpenSide` — kicks to a side-sheet / canvas mode when the
//     user really wants a full-screen read. Rendered as a "Open" chip in
//     the header so the affordance is discoverable without cluttering.
//   · body is pre-styled `<pre>` with horizontal scroll; no syntax color
//     yet (Prism / Shiki would require a lazy-load and isn't in scope).

export interface FilePreviewCardProps {
  /** Display filename — e.g. "SKILL.md", "config.yaml". */
  name: string;
  /** Raw file body. Lines count is derived from this. */
  content: string;
  /** Language tag shown as a pill. Defaults from filename extension. */
  language?: string;
  /** Optional size override — e.g. "1.8 KB". Derived from content length
      when omitted. */
  size?: string;
  /** Start expanded. Default false. */
  defaultOpen?: boolean;
  /** Max height (px) for the expanded body. Default 320. */
  maxHeight?: number;
  /** Extra caption beside the filename — e.g. "9 sections". */
  meta?: React.ReactNode;
  /** If provided, a "Open" chip appears in the header that calls this
      callback — typically the caller opens a side sheet / modal with the
      full content at full height. */
  onOpenSide?: () => void;
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function FilePreviewCard({ name, content, language, size, defaultOpen = false, maxHeight = 320, meta, onOpenSide }: FilePreviewCardProps) {
  // Single-affordance card: the whole row is the button. Clicking opens the
  // side sheet when `onOpenSide` is provided (preferred path for long files),
  // otherwise falls back to inline expansion. No Open/Copy/Expand toolbar —
  // those belonged inside the sheet, not on top of every chat bubble.
  const [open, setOpen] = React.useState(defaultOpen);
  const [hover, setHover] = React.useState(false);
  // `language` is kept on the props for future syntax-highlight wiring, but
  // intentionally not rendered — the filename extension already carries that
  // signal, the pill was redundant chrome.
  void language;
  const lines = React.useMemo(() => content.split("\n").length, [content]);
  const resolvedSize = size ?? humanBytes(new Blob([content]).size);
  const handleActivate = () => {
    if (onOpenSide) onOpenSide();
    else setOpen((o) => !o);
  };
  const isOpenInline = open && !onOpenSide;
  return (
    <div
      style={{
        border: "1px solid var(--border-color)",
        borderRadius: "var(--radius-md)",
        background: "var(--bg-surface)",
        overflow: "hidden",
        fontSize: 13,
      }}
    >
      <button
        type="button"
        onClick={handleActivate}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        aria-expanded={onOpenSide ? undefined : open}
        aria-haspopup={onOpenSide ? "dialog" : undefined}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "8px 10px",
          border: 0,
          background: hover ? "var(--bg-subtle)" : "transparent",
          textAlign: "left",
          cursor: "pointer",
          fontFamily: "inherit",
          fontSize: 13,
          color: "var(--text-primary)",
          transition: "background 120ms var(--ease-out)",
          borderBottom: isOpenInline ? "1px solid var(--border-color)" : "none",
        }}
      >
        <span
          aria-hidden
          style={{
            width: 18,
            height: 18,
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-tertiary)",
          }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M3 1h5l3 3v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1zM8 1v3h3" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          </svg>
        </span>
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 12.5,
            fontWeight: 600,
            letterSpacing: "-0.01em",
            color: "var(--text-primary)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            maxWidth: 240,
          }}
        >
          {name}
        </span>
        <span style={{ fontSize: 11.5, color: "var(--text-tertiary)", fontFeatureSettings: '"tnum" 1' }}>
          {lines} lines · {resolvedSize}
        </span>
        {meta && <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>· {meta}</span>}
        <span style={{ flex: 1 }} />
        <span
          aria-hidden
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 20,
            height: 20,
            flexShrink: 0,
            color: hover ? "var(--text-primary)" : "var(--text-tertiary)",
            transform: isOpenInline ? "rotate(90deg)" : "rotate(0deg)",
            transition: "transform 140ms var(--ease-out), color 120ms var(--ease-out)",
          }}
        >
          <svg width="12" height="12" viewBox="0 0 14 14" fill="none">
            <path d="M5 3l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      {isOpenInline && (
        <pre
          style={{
            margin: 0,
            padding: "10px 14px",
            maxHeight,
            overflowY: "auto",
            overflowX: "hidden",
            background: "#0E0E0C",
            color: "#E7E5E2",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            fontSize: 12.5,
            lineHeight: 1.55,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            overflowWrap: "anywhere",
          }}
        >
          <code>{content}</code>
        </pre>
      )}
    </div>
  );
}
