"use client";

import * as React from "react";

/**
 * SegmentedControl — capsule-style tab group for switching views inside a
 * surface (e.g. AppBar center: Preview / Dashboard / Code).
 *
 * Differs from:
 *   - Tabs      (underline, for content panels in docs/settings)
 *   - TabBar    (pill, for filter chips on /discover)
 */

export interface SegmentedControlOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentedControlOption<T>[];
  size?: "sm" | "md";
  ariaLabel?: string;
}

export function SegmentedControl<T extends string = string>({ value, onChange, options, size = "md", ariaLabel = "View" }: SegmentedControlProps<T>) {
  const h = size === "sm" ? 30 : 34;
  const px = size === "sm" ? 10 : 14;
  const fs = size === "sm" ? 12.5 : 13;
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: 2,
        height: h + 4,
        borderRadius: 999,
        background: "var(--bg-subtle)",
        gap: 2,
      }}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={opt.disabled}
            onClick={() => !opt.disabled && onChange(opt.value)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              height: h,
              padding: `0 ${px}px`,
              borderRadius: 999,
              border: 0,
              background: selected ? "var(--bg-surface)" : "transparent",
              color: selected ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: fs,
              fontWeight: selected ? 600 : 500,
              fontFamily: "inherit",
              cursor: opt.disabled ? "not-allowed" : "pointer",
              opacity: opt.disabled ? 0.5 : 1,
              boxShadow: selected ? "var(--shadow-xs)" : undefined,
              transition: "background 140ms var(--ease-out), color 140ms var(--ease-out)",
            }}
            onMouseEnter={(e) => {
              if (!selected && !opt.disabled) (e.currentTarget as HTMLElement).style.color = "var(--text-primary)";
            }}
            onMouseLeave={(e) => {
              if (!selected) (e.currentTarget as HTMLElement).style.color = "var(--text-secondary)";
            }}
          >
            {opt.icon && (
              <span aria-hidden style={{ display: "inline-flex" }}>
                {opt.icon}
              </span>
            )}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
