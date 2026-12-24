"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CodePanel } from "../CodePanel";

export function detectLang(path: string): "markdown" | "html" | "tsx" | "json" {
  if (path.endsWith(".md")) return "markdown";
  if (path.endsWith(".html") || path.endsWith(".htm")) return "html";
  if (path.endsWith(".json")) return "json";
  return "tsx";
}

export function FilePreviewSheet({
  open,
  filename,
  content,
  loading,
  onClose,
}: {
  open: boolean;
  filename: string | null;
  content: string | null;
  loading: boolean;
  onClose: () => void;
}) {
  const [rendered, setRendered] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      const renderTimer = window.setTimeout(() => {
        setRendered(true);
        setVisible(false);
      }, 0);
      const enterTimer = window.setTimeout(() => setVisible(true), 16);
      return () => {
        window.clearTimeout(renderTimer);
        window.clearTimeout(enterTimer);
      };
    }
    const hideTimer = window.setTimeout(() => setVisible(false), 0);
    const unrenderTimer = window.setTimeout(() => setRendered(false), 180);
    return () => {
      window.clearTimeout(hideTimer);
      window.clearTimeout(unrenderTimer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!rendered || !filename) return null;

  const language = detectLang(filename);

  // zIndex 200 — must sit above PublishMenu / BackgroundRunPopover
  // (both zIndex 140 / 100), otherwise the floating publish button eats the
  // drawer's bottom-right quadrant and makes the preview look "half
  // hidden". Still below toast-level 9999 so alerts can override.
  //
  // Rendered via a body portal so `position: fixed` is relative to the
  // viewport and not to any ancestor containing block. A Studio ancestor
  // uses `transform` / `backdrop-filter` / `contain: paint` (needed for
  // the preview iframe sidebar animations), which silently promotes every
  // fixed descendant to be positioned relative to that ancestor — visible
  // as the drawer only covering the left half of the screen instead of
  // the whole viewport.
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="studio-file-preview-root" style={{ position: "fixed", inset: 0, zIndex: 200, pointerEvents: "none" }}>
      <div
        onClick={onClose}
        style={{
          position: "absolute",
          inset: 0,
          background: "rgba(15,23,42,0.18)",
          backdropFilter: "blur(1px)",
          pointerEvents: "auto",
          opacity: visible ? 1 : 0,
          transition: "opacity 180ms ease",
        }}
      />
      <aside
        className="studio-file-preview-sheet max-[640px]:!inset-0 max-[640px]:!w-screen max-[640px]:!max-w-none max-[640px]:!min-w-0 max-[640px]:!transform-none"
        role="dialog"
        aria-modal="true"
        aria-label={filename}
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          width: "min(920px, 52vw)",
          maxWidth: "100%",
          background: "var(--bg-surface)",
          borderLeft: "1px solid var(--border-color)",
          boxShadow: "-24px 0 60px rgba(15,23,42,0.18)",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          pointerEvents: "auto",
          opacity: visible ? 1 : 0,
          transform: visible ? "translateX(0)" : "translateX(28px)",
          transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease",
        }}
      >
        <div
          style={{
            height: 56,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "0 16px",
            borderBottom: "1px solid var(--border-color)",
            background: "var(--bg-surface)",
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: "var(--text-primary)",
                fontFamily: "var(--font-mono)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {filename}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              border: "1px solid var(--border-color)",
              background: "var(--bg-surface)",
              color: "var(--text-secondary)",
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: 16,
              lineHeight: 1,
            }}
            aria-label="Close file preview"
          >
            ×
          </button>
        </div>
        <div style={{ flex: 1, minHeight: 0, height: "100%", overflow: "hidden" }}>
          <CodePanel filename={filename} language={language} content={content} loading={loading} showHeader={false} />
        </div>
      </aside>
    </div>,
    document.body
  );
}
