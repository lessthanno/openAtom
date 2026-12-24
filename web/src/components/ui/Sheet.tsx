"use client";

import * as React from "react";
import { createPortal } from "react-dom";

/**
 * Sheet — side-anchored drawer. Used for mobile sidebar, settings drawer,
 * agent detail preview, etc.
 *
 * Side:  left | right (default right)
 * ESC closes. Backdrop click closes.
 *
 * Rendered via a body portal so `position: fixed` is relative to the viewport
 * rather than the nearest ancestor containing block. Without the portal, a
 * caller inside a CSS stacking context with `transform` / `backdrop-filter`
 * / `contain: paint` (e.g. animated studio sidebars) would trap the backdrop
 * and drawer inside that ancestor — the drawer would only cover the sidebar
 * width instead of the full viewport, which looks like "the sheet is cut in
 * half" in the UI.
 */

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  side?: "left" | "right";
  title?: React.ReactNode;
  width?: number;
  children?: React.ReactNode;
  /** When false, the content wrapper drops its 20px padding so children can
      render edge-to-edge (e.g. dark code viewers that want to paint the
      whole drawer surface themselves). Default true. */
  padded?: boolean;
}

export function Sheet({ open, onClose, side = "right", title, width = 380, children, padded = true }: SheetProps) {
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  // SSR guard — createPortal requires a live DOM target. During Next.js
  // server render we bail and the portal takes over on client hydration.
  if (typeof document === "undefined") return null;

  const anchor = side === "right" ? { right: 0 } : { left: 0 };
  const from = side === "right" ? "translateX(100%)" : "translateX(-100%)";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={typeof title === "string" ? title : "Sheet"}
      onClick={onClose}
      className="x-sheet-root"
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(28,25,23,0.44)",
        zIndex: 1000,
        animation: "x-fade-in 140ms var(--ease-out, ease)",
      }}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className={`x-sheet-panel x-sheet-panel-${side}`}
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          ...anchor,
          width,
          maxWidth: "100%",
          background: "var(--bg-surface)",
          boxShadow: "var(--shadow-lg)",
          display: "flex",
          flexDirection: "column",
          animation: `x-sheet-in 240ms var(--ease-out, ease)`,
        }}
      >
        {title && (
          <header
            style={{
              padding: "14px 20px",
              borderBottom: "1px solid var(--border-subtle)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 16,
              fontWeight: 600,
            }}
          >
            <span>{title}</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              style={{
                background: "transparent",
                border: 0,
                cursor: "pointer",
                fontSize: 18,
                color: "var(--text-secondary)",
                padding: 4,
              }}
            >
              ×
            </button>
          </header>
        )}
        <div style={{ flex: 1, overflow: "auto", padding: padded ? 20 : 0 }}>{children}</div>
      </aside>
      <style>{`
        @keyframes x-fade-in { from { opacity: 0 } to { opacity: 1 } }
        @keyframes x-sheet-in { from { transform: ${from} } to { transform: translateX(0) } }
      `}</style>
    </div>,
    document.body
  );
}
