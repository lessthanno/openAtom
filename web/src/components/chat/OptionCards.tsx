"use client";

import type { OptionCard } from "@/lib/types";

export function OptionCards({ options, onSelect, disabled }: { options: OptionCard[]; onSelect: (option: OptionCard) => void; disabled?: boolean }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${options.length <= 3 ? options.length : 2}, 1fr)`,
        gap: 10,
        marginTop: 12,
        marginBottom: 4,
      }}
    >
      {options.map((opt) => (
        <button
          key={opt.id}
          onClick={() => !disabled && onSelect(opt)}
          disabled={disabled}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 6,
            padding: "14px 16px",
            borderRadius: 12,
            border: "1.5px solid var(--border-default)",
            background: "var(--bg-surface)",
            cursor: disabled ? "default" : "pointer",
            textAlign: "left",
            transition: "all 150ms ease",
            opacity: disabled ? 0.6 : 1,
          }}
          onMouseEnter={(e) => {
            if (disabled) return;
            e.currentTarget.style.borderColor = "var(--brand)";
            e.currentTarget.style.background = "#FAFAFF";
            e.currentTarget.style.transform = "translateY(-1px)";
          }}
          onMouseLeave={(e) => {
            if (disabled) return;
            e.currentTarget.style.borderColor = "var(--border-default)";
            e.currentTarget.style.background = "var(--bg-surface)";
            e.currentTarget.style.transform = "translateY(0)";
          }}
        >
          <span style={{ fontSize: 24, lineHeight: 1 }}>{opt.icon}</span>
          <span
            style={{
              fontSize: 14,
              fontWeight: 600,
              color: "var(--text-primary)",
              letterSpacing: "-0.01em",
            }}
          >
            {opt.title}
          </span>
          <span style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.5 }}>{opt.desc}</span>
        </button>
      ))}
    </div>
  );
}
