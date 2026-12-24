"use client";

import type { PlanData } from "@/lib/types";

const TEMPLATE_LABELS: Record<string, string> = {
  "form-result": "Form result",
  chat: "Chat",
  dashboard: "Dashboard",
  "upload-result": "Upload result",
  scheduler: "Scheduler",
};

export function PlanCard({
  plan,
  onApprove,
  onRevise,
  loading,
}: {
  plan: PlanData;
  onApprove: () => void;
  onRevise: (feedback: string) => void;
  loading?: boolean;
}) {
  return (
    <div
      style={{
        borderRadius: 16,
        border: "1.5px solid var(--brand)",
        overflow: "hidden",
        marginTop: 16,
        marginBottom: 8,
        background: "var(--bg-surface)",
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: "16px 20px 12px",
          borderBottom: "1px solid #F0F0F0",
          display: "flex",
          alignItems: "center",
          gap: 10,
        }}
      >
        <div
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            background: "var(--text-primary)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-primary)",
            fontSize: 16,
          }}
        >
          {plan.name.charAt(0)}
        </div>
        <div>
          <div style={{ fontSize: 16, fontWeight: 700, color: "#000", letterSpacing: "-0.01em" }}>{plan.name}</div>
          <div style={{ fontSize: 13, color: "#666" }}>{plan.description}</div>
        </div>
      </div>

      {/* Body */}
      <div style={{ padding: "16px 20px" }}>
        {/* Template */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: "0.05em",
              color: "var(--brand)",
              textTransform: "uppercase",
              background: "#EEF0FF",
              padding: "3px 8px",
              borderRadius: 4,
            }}
          >
            {TEMPLATE_LABELS[plan.template] ?? plan.template}
          </span>
        </div>

        {/* Features */}
        <div style={{ marginBottom: 14 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "#999",
              marginBottom: 6,
              letterSpacing: "0.03em",
            }}
          >
            Features
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {plan.features.map((f, i) => (
              <span
                key={i}
                style={{
                  fontSize: 13,
                  color: "#333",
                  background: "#F5F5F5",
                  padding: "4px 10px",
                  borderRadius: 6,
                }}
              >
                {f}
              </span>
            ))}
          </div>
        </div>

        {/* Inputs */}
        <div style={{ marginBottom: 14 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "#999",
              marginBottom: 6,
              letterSpacing: "0.03em",
            }}
          >
            Inputs
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {plan.inputs.map((inp) => (
              <span
                key={inp.name}
                style={{
                  fontSize: 13,
                  color: "#555",
                  background: "#F5F5F5",
                  padding: "4px 10px",
                  borderRadius: 6,
                }}
              >
                {inp.label}
                <span style={{ color: "#AAA", marginLeft: 4, fontSize: 11 }}>{inp.type}</span>
              </span>
            ))}
          </div>
        </div>

        {/* Output format */}
        <div style={{ marginBottom: 14 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "#999",
              marginBottom: 6,
              letterSpacing: "0.03em",
            }}
          >
            Output
          </div>
          <div style={{ fontSize: 13, color: "#555", lineHeight: 1.6 }}>{plan.outputFormat}</div>
        </div>

        {/* AI Personality */}
        <div style={{ marginBottom: 0 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "#999",
              marginBottom: 6,
              letterSpacing: "0.03em",
            }}
          >
            AI role
          </div>
          <div
            style={{
              fontSize: 13,
              color: "#555",
              lineHeight: 1.6,
              background: "#FAFAFF",
              padding: "10px 12px",
              borderRadius: 8,
              border: "1px solid #EEF0FF",
            }}
          >
            {plan.personality}
          </div>
        </div>
      </div>

      {/* Actions */}
      <div
        style={{
          padding: "12px 20px 16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 10,
          borderTop: "1px solid #F0F0F0",
        }}
      >
        <button
          onClick={() => onRevise("I want to revise the plan")}
          disabled={loading}
          style={{
            height: 36,
            padding: "0 16px",
            borderRadius: 8,
            border: "1px solid var(--border-default)",
            background: "var(--bg-surface)",
            color: "#555",
            fontSize: 13,
            fontWeight: 500,
            cursor: loading ? "not-allowed" : "pointer",
            transition: "all 150ms",
          }}
        >
          Revise plan
        </button>
        <button
          onClick={onApprove}
          disabled={loading}
          style={{
            height: 36,
            padding: "0 20px",
            borderRadius: 8,
            border: "none",
            background: loading ? "var(--border-default)" : "var(--brand)",
            color: loading ? "var(--text-tertiary)" : "var(--text-inverse)",
            fontSize: 13,
            fontWeight: 600,
            cursor: loading ? "not-allowed" : "pointer",
            boxShadow: loading ? "none" : "0 2px 8px rgba(8,240,165,0.24)",
            transition: "all 150ms",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          {loading ? (
            "Generating…"
          ) : (
            <>
              Start generating
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M3 7h8M8 4l3 3-3 3" stroke="var(--text-inverse)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
