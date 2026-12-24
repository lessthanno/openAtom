"use client";

import * as React from "react";

/**
 * AppBar — persistent full-width top bar for workbench surfaces.
 *
 * Layout: left / center / right slots, 56px tall, sits above SidebarShell.
 * Pair with:
 *   - WorkspaceIdentity  (left)    — logo + workspace + optional app title
 *   - SegmentedControl   (center)  — Preview / Dashboard / Code style
 *   - ViewActions        (right)   — any inline toolbar
 *   - BackButton                    — contextual "go up"
 *   - AppSubNav                     — appears below AppBar for secondary nav
 *
 * This is a pure layout container; it does not own any state.
 */

// ── AppBar ───────────────────────────────────────────────
export interface AppBarProps {
  left?: React.ReactNode;
  center?: React.ReactNode;
  right?: React.ReactNode;
  /** Rendered as a second row below the main bar (for secondary nav). */
  subnav?: React.ReactNode;
  /** Add 1px bottom border (default true). */
  bordered?: boolean;
  /** Glass / frosted effect (default false). */
  glass?: boolean;
}

export function AppBar({ left, center, right, subnav, bordered = true, glass }: AppBarProps) {
  return (
    <header
      style={{
        display: "flex",
        flexDirection: "column",
        background: glass ? "var(--glass-surface, rgba(255,255,255,0.86))" : "var(--bg-surface)",
        backdropFilter: glass ? "blur(var(--glass-blur, 20px))" : undefined,
        WebkitBackdropFilter: glass ? "blur(var(--glass-blur, 20px))" : undefined,
        borderBottom: bordered ? "1px solid var(--border-color)" : "none",
        position: "sticky",
        top: 0,
        zIndex: 30,
      }}
    >
      <div
        className="x-appbar-row"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "0 20px",
          height: 64,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flexShrink: 0 }}>{left}</div>
        <div
          style={{
            flex: 1,
            display: "flex",
            justifyContent: "center",
            minWidth: 0,
          }}
        >
          {center}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 0 }}>{right}</div>
      </div>
      {subnav && (
        <div
          className="x-appbar-subnav-row"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "0 20px",
            height: 44,
            borderTop: "1px solid var(--border-subtle)",
            minWidth: 0,
            width: "100%",
            overflowX: "auto",
          }}
        >
          {subnav}
        </div>
      )}
    </header>
  );
}

// ── WorkspaceIdentity ────────────────────────────────────
export interface WorkspaceIdentityProps {
  logo?: React.ReactNode;
  /** Primary line (app name when inside an app; workspace name when at root). */
  title: React.ReactNode;
  /** Secondary line beneath the title (workspace when app is shown). */
  subtitle?: React.ReactNode;
  /** Attach a chevron to hint this is a switcher. */
  switcher?: boolean;
  onClick?: () => void;
}

export function WorkspaceIdentity({ logo, title, subtitle, switcher, onClick }: WorkspaceIdentityProps) {
  const isButton = !!onClick || switcher;
  const Base = isButton ? "button" : "div";
  return (
    <Base
      type={isButton ? "button" : undefined}
      onClick={onClick}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 10,
        padding: "6px 10px 6px 6px",
        borderRadius: "var(--radius-md)",
        border: 0,
        background: "transparent",
        cursor: isButton ? "pointer" : "default",
        fontFamily: "inherit",
        color: "var(--text-primary)",
        textAlign: "left",
        transition: "background 120ms var(--ease-out)",
      }}
      onMouseEnter={(e) => {
        if (isButton) (e.currentTarget as HTMLElement).style.background = "var(--bg-subtle)";
      }}
      onMouseLeave={(e) => {
        if (isButton) (e.currentTarget as HTMLElement).style.background = "transparent";
      }}
    >
      {logo && (
        <span
          aria-hidden
          style={{
            width: 28,
            height: 28,
            borderRadius: "var(--radius-sm)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 12,
            fontWeight: 700,
            flexShrink: 0,
            overflow: "hidden",
          }}
        >
          {logo}
        </span>
      )}
      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span
          style={{
            fontSize: 13.5,
            fontWeight: 600,
            letterSpacing: "-0.01em",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {title}
        </span>
        {subtitle && (
          <span
            style={{
              fontSize: 11.5,
              color: "var(--text-tertiary)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              lineHeight: 1.3,
            }}
          >
            {subtitle}
          </span>
        )}
      </span>
      {switcher && (
        <span aria-hidden style={{ fontSize: 11, color: "var(--text-tertiary)", marginLeft: 2 }}>
          ⌄
        </span>
      )}
    </Base>
  );
}

// ── BackButton ───────────────────────────────────────────
export interface BackButtonProps {
  onClick: () => void;
  label?: string;
  variant?: "icon" | "text";
}

export function BackButton({ onClick, label = "Back", variant = "icon" }: BackButtonProps) {
  if (variant === "text") {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          padding: "6px 10px",
          borderRadius: "var(--radius-md)",
          border: "1px solid var(--border-color)",
          background: "var(--bg-surface)",
          color: "var(--text-primary)",
          fontSize: 13,
          fontFamily: "inherit",
          cursor: "pointer",
        }}
      >
        <span aria-hidden style={{ fontSize: 14 }}>
          ‹
        </span>
        {label}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      style={{
        width: 32,
        height: 32,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "var(--radius-md)",
        border: "1px solid var(--border-color)",
        background: "var(--bg-surface)",
        color: "var(--text-primary)",
        cursor: "pointer",
        flexShrink: 0,
        fontFamily: "inherit",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="15 18 9 12 15 6" />
      </svg>
    </button>
  );
}

// ── SidebarToggle ────────────────────────────────────────
export interface SidebarToggleProps {
  collapsed: boolean;
  onClick: () => void;
  /** Which side the sidebar lives on, so the arrow points the right direction. */
  side?: "left" | "right";
}

export function SidebarToggle({ collapsed, onClick, side = "left" }: SidebarToggleProps) {
  const pointRight = side === "left" ? collapsed : !collapsed;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      style={{
        width: 32,
        height: 32,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "var(--radius-md)",
        border: "1px solid var(--border-color)",
        background: "var(--bg-surface)",
        color: "var(--text-secondary)",
        cursor: "pointer",
        flexShrink: 0,
        fontFamily: "inherit",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {pointRight ? (
          <>
            <polyline points="13 17 18 12 13 7" />
            <polyline points="6 17 11 12 6 7" />
          </>
        ) : (
          <>
            <polyline points="11 17 6 12 11 7" />
            <polyline points="18 17 13 12 18 7" />
          </>
        )}
      </svg>
    </button>
  );
}
