import * as React from "react";
import { AgentPortrait } from "@/components/shared/AgentPortrait";

/**
 * QuestionCard — Cursor-style clarify dialog rendered inline in a chat.
 *
 * An agent (typically the Planner) can pause the build flow to ask the
 * user a focused clarifying question. Shown as a compact card with the
 * persona label, a "why I'm asking" line, and either a row of choice
 * buttons or a text input. On submit the card collapses to a read-only
 * summary so the conversation stays readable on re-scroll.
 */

export interface QuestionCardQuestion {
  /** Stable id for routing the user's answer back to the agent. */
  id: string;
  /** The question shown above the inputs. */
  q: string;
  /** "choice" renders a pill button row; "text" renders a single-line input. */
  type: "choice" | "text";
  /** Only used when type === "choice". */
  options?: string[];
}

export interface QuestionCardProps {
  /** Who is asking — drives the persona label and accent. */
  agent: {
    key: string;
    name: string;
    role?: string;
    initial: string;
    color: string;
  };
  /** One-sentence "why I'm asking" shown above the question(s). */
  reason?: string;
  /** 1-2 questions. More than that turns into a survey — keep it tight. */
  questions: QuestionCardQuestion[];
  /**
   * If defined, the card is shown in read-only submitted mode with these
   * answers as the display values. Pass undefined for the interactive state.
   */
  submittedAnswers?: Record<string, string>;
  /** Fires when the user clicks "Continue" with all questions answered. */
  onSubmit?: (answers: Record<string, string>) => void;
  /** Fires when the user skips every question and accepts defaults. */
  onSkip?: () => void;
  /** Copy for the submit button. Defaults to "Continue". */
  submitLabel?: string;
  skipLabel?: string;
  skipped?: boolean;
}

export function QuestionCard({
  agent,
  reason,
  questions,
  submittedAnswers,
  onSubmit,
  onSkip,
  submitLabel = "Continue",
  skipLabel = "Skip",
  skipped = false,
}: QuestionCardProps): React.ReactElement {
  const [draft, setDraft] = React.useState<Record<string, string>>(submittedAnswers ?? {});
  const submitted = submittedAnswers != null;
  const allAnswered = questions.every((q) => (draft[q.id] ?? "").trim());

  return (
    <div
      style={{
        marginTop: 10,
        padding: "14px 16px",
        borderRadius: 20,
        border: "1px solid var(--border-default, rgba(28,25,23,0.08))",
        background: "var(--bg-surface, #fff)",
        boxShadow: submitted ? "none" : "0 1px 2px rgba(28,25,23,0.04), 0 0 0 1px rgba(28,25,23,0.02) inset",
      }}
    >
      {/* Header: identity stays textual so it shares the chat content grid. */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <AgentPortrait agentKey={agent.key} size={28} />
        <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-primary)" }}>{agent.name}</span>
        {agent.role && <em className="studio-agent-role text-[12.5px] text-[var(--brand)] italic">{agent.role}</em>}
        <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--text-tertiary)" }}>{skipped ? "Skipped" : submitted ? "Answered" : "Needs your input"}</span>
      </div>

      {/* Reason */}
      {reason && !submitted && (
        <div
          style={{
            fontSize: 13,
            color: "var(--text-secondary)",
            lineHeight: 1.55,
            marginBottom: 14,
            paddingLeft: 10,
            borderLeft: `2px solid ${agent.color}33`,
          }}
        >
          {reason}
        </div>
      )}

      {/* Questions */}
      {submitted ? (
        skipped ? (
          <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55 }}>Clarification skipped. Continuing with defaults.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {questions.map((q) => (
              <div key={q.id} style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                <div style={{ color: "var(--text-tertiary)", marginBottom: 2 }}>{q.q}</div>
                <div
                  style={{
                    color: "var(--text-primary)",
                    fontWeight: 500,
                  }}
                >
                  {submittedAnswers?.[q.id] ?? ""}
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {questions.map((q) => (
            <div key={q.id}>
              <div
                style={{
                  fontSize: 13.5,
                  color: "var(--text-primary)",
                  fontWeight: 500,
                  marginBottom: 8,
                }}
              >
                {q.q}
              </div>
              {q.type === "choice" && q.options ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {q.options.map((opt) => {
                    const active = draft[q.id] === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setDraft((d) => ({ ...d, [q.id]: opt }))}
                        style={{
                          fontSize: 12.5,
                          padding: "6px 12px",
                          borderRadius: 999,
                          border: `1px solid ${active ? agent.color : "var(--border-default, rgba(28,25,23,0.1))"}`,
                          background: active ? `${agent.color}14` : "var(--bg-surface, #fff)",
                          color: active ? agent.color : "var(--text-secondary)",
                          cursor: "pointer",
                          fontWeight: active ? 600 : 500,
                          fontFamily: "inherit",
                          transition: "all 80ms",
                        }}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <input
                  type="text"
                  value={draft[q.id] ?? ""}
                  onChange={(e) => setDraft((d) => ({ ...d, [q.id]: e.target.value }))}
                  placeholder="Type here…"
                  style={{
                    width: "100%",
                    fontSize: 13,
                    padding: "8px 12px",
                    borderRadius: 8,
                    border: "1px solid var(--border-default, rgba(28,25,23,0.1))",
                    background: "var(--bg-surface, #fff)",
                    outline: "none",
                    fontFamily: "inherit",
                    color: "var(--text-primary)",
                    boxSizing: "border-box",
                  }}
                />
              )}
            </div>
          ))}
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
            <button
              type="button"
              onClick={() => allAnswered && onSubmit?.(draft)}
              disabled={!allAnswered}
              style={{
                fontSize: 13,
                padding: "7px 18px",
                borderRadius: 8,
                border: "none",
                background: allAnswered ? agent.color : "var(--bg-muted, #E5E5E5)",
                color: allAnswered ? "#fff" : "var(--text-placeholder, #A8A29E)",
                cursor: allAnswered ? "pointer" : "not-allowed",
                fontWeight: 600,
                fontFamily: "inherit",
                transition: "background 120ms",
              }}
            >
              {submitLabel}
            </button>
            {onSkip ? (
              <button
                type="button"
                onClick={() => onSkip()}
                style={{
                  fontSize: 13,
                  padding: "7px 14px",
                  borderRadius: 8,
                  border: "1px solid var(--border-default, rgba(28,25,23,0.1))",
                  background: "transparent",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                  fontFamily: "inherit",
                }}
              >
                {skipLabel}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
