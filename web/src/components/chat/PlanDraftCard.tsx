"use client";

import { useState } from "react";

export function PlanDraftCard({
  summary,
  status,
  loading,
  onApprove,
  onRevise,
}: {
  summary: string;
  status: "awaiting_approval" | "approved";
  loading?: boolean;
  onApprove?: () => void;
  onRevise?: (feedback: string) => void;
}) {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const awaiting = status === "awaiting_approval";

  return (
    <div
      style={{
        marginTop: 12,
        padding: "14px 16px",
        borderRadius: 20,
        border: "1px solid var(--border-default, rgba(28,25,23,0.08))",
        background: "var(--bg-surface, #fff)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-primary)" }}>Plan</span>
        <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--text-tertiary)" }}>{awaiting ? "Awaiting approval" : "Approved"}</span>
      </div>
      <div style={{ fontSize: 13.5, lineHeight: 1.65, color: "var(--text-primary)" }}>{summary}</div>
      {awaiting && (
        <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          {revising ? (
            <>
              <textarea
                value={feedback}
                disabled={loading}
                onChange={(event) => setFeedback(event.target.value)}
                placeholder="Describe what to change…"
                rows={3}
                style={{
                  width: "100%",
                  resize: "vertical",
                  fontSize: 13,
                  padding: "8px 12px",
                  borderRadius: 12,
                  border: "1px solid var(--border-default, rgba(28,25,23,0.1))",
                  fontFamily: "inherit",
                  boxSizing: "border-box",
                }}
              />
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  disabled={loading || !feedback.trim()}
                  onClick={() => onRevise?.(feedback.trim())}
                  style={{
                    fontSize: 13,
                    padding: "7px 14px",
                    borderRadius: 999,
                    border: "none",
                    background: feedback.trim() ? "var(--text-primary)" : "var(--bg-muted, #E5E5E5)",
                    color: feedback.trim() ? "#fff" : "var(--text-placeholder, #A8A29E)",
                    cursor: feedback.trim() ? "pointer" : "not-allowed",
                    fontFamily: "inherit",
                    fontWeight: 600,
                  }}
                >
                  {loading ? "Revising…" : "Submit revision"}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => setRevising(false)}
                  style={{
                    fontSize: 13,
                    padding: "7px 14px",
                    borderRadius: 999,
                    border: "1px solid var(--border-default, rgba(28,25,23,0.1))",
                    background: "transparent",
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                disabled={loading}
                onClick={() => onApprove?.()}
                style={{
                  fontSize: 13,
                  padding: "7px 16px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--accent, #213fe0)",
                  color: "#fff",
                  cursor: loading ? "not-allowed" : "pointer",
                  fontFamily: "inherit",
                  fontWeight: 600,
                }}
              >
                Approve and start
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => setRevising(true)}
                style={{
                  fontSize: 13,
                  padding: "7px 14px",
                  borderRadius: 999,
                  border: "1px solid var(--border-default, rgba(28,25,23,0.1))",
                  background: "transparent",
                  cursor: loading ? "not-allowed" : "pointer",
                  fontFamily: "inherit",
                }}
              >
                Revise plan
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
