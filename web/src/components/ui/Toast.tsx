"use client";

import * as React from "react";

/**
 * Toast — queue-based notification stack, bottom-right by default.
 *
 * Usage:
 *   1. Wrap app in <ToastProvider /> once (web/app/layout.tsx).
 *   2. `const toast = useToast(); toast.success("saved")` anywhere.
 */

export type ToastTone = "default" | "success" | "danger" | "warning" | "info";

interface ToastItem {
  id: string;
  tone: ToastTone;
  title: React.ReactNode;
  description?: React.ReactNode;
  durationMs: number;
}

type ToastFn = (title: React.ReactNode, opts?: { description?: React.ReactNode; durationMs?: number }) => string;

interface ToastCtx {
  show: (tone: ToastTone, title: React.ReactNode, opts?: Parameters<ToastFn>[1]) => string;
  default: ToastFn;
  success: ToastFn;
  danger: ToastFn;
  warning: ToastFn;
  info: ToastFn;
  dismiss: (id: string) => void;
}

const Ctx = React.createContext<ToastCtx | null>(null);

export function useToast(): ToastCtx | null {
  return React.useContext(Ctx);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);

  const dismiss = React.useCallback((id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id));
  }, []);

  const show = React.useCallback<ToastCtx["show"]>(
    (tone, title, opts) => {
      const id = Math.random().toString(36).slice(2);
      const durationMs = opts?.durationMs ?? 4000;
      setItems((prev) => [...prev, { id, tone, title, description: opts?.description, durationMs }]);
      if (durationMs > 0) setTimeout(() => dismiss(id), durationMs);
      return id;
    },
    [dismiss]
  );

  const value = React.useMemo<ToastCtx>(
    () => ({
      show,
      default: (t, o) => show("default", t, o),
      success: (t, o) => show("success", t, o),
      danger: (t, o) => show("danger", t, o),
      warning: (t, o) => show("warning", t, o),
      info: (t, o) => show("info", t, o),
      dismiss,
    }),
    [show, dismiss]
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        style={{
          position: "fixed",
          bottom: 24,
          right: 24,
          zIndex: 1100,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          width: 320,
          pointerEvents: "none",
        }}
      >
        {items.map((t) => (
          <ToastBubble key={t.id} item={t} onDismiss={() => dismiss(t.id)} />
        ))}
      </div>
    </Ctx.Provider>
  );
}

function ToastBubble({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const accent: Record<ToastTone, { bg: string; border: string; icon: string }> = {
    default: { bg: "var(--bg-surface)", border: "var(--border-color)", icon: "•" },
    success: { bg: "#F0FDF4", border: "rgba(22,163,74,0.3)", icon: "✓" },
    danger: { bg: "#FEF2F2", border: "rgba(220,38,38,0.3)", icon: "✕" },
    warning: { bg: "#FFFBEB", border: "rgba(217,119,6,0.3)", icon: "!" },
    info: { bg: "#EFF6FF", border: "rgba(37,99,235,0.3)", icon: "i" },
  };
  const color: Record<ToastTone, string> = {
    default: "var(--text-primary)",
    success: "var(--success)",
    danger: "var(--danger)",
    warning: "var(--warning)",
    info: "var(--info)",
  };
  const a = accent[item.tone];
  return (
    <div
      role="status"
      style={{
        pointerEvents: "auto",
        background: a.bg,
        border: `1px solid ${a.border}`,
        borderRadius: "var(--radius-lg)",
        padding: "12px 14px",
        boxShadow: "var(--shadow-md)",
        display: "flex",
        gap: 10,
        alignItems: "flex-start",
        animation: "x-toast-in 180ms var(--ease-out, ease)",
      }}
    >
      <span
        aria-hidden
        style={{
          width: 22,
          height: 22,
          borderRadius: "50%",
          background: color[item.tone],
          color: "#fff",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 11,
          fontWeight: 700,
          flexShrink: 0,
        }}
      >
        {a.icon}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text-primary)" }}>{item.title}</div>
        {item.description && <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 2 }}>{item.description}</div>}
      </div>
      <button
        onClick={onDismiss}
        aria-label="Close"
        style={{
          background: "transparent",
          border: 0,
          cursor: "pointer",
          fontSize: 16,
          color: "var(--text-tertiary)",
          lineHeight: 1,
          padding: 2,
        }}
      >
        ×
      </button>
      <style>{`
        @keyframes x-toast-in {
          from { opacity: 0; transform: translateX(12px) }
          to   { opacity: 1; transform: translateX(0) }
        }
      `}</style>
    </div>
  );
}
