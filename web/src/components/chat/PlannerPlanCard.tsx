"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { type PlannerPlanData } from "./planner/plan-data";
import { BadgeOverlay } from "./planner/PersonaBadge";
import { plannerPersonaTheme, plannerPersonaLabel, plannerPersonaInitial } from "./planner/persona";

export function PlannerPlanCard({ plan, style, language = "en" }: { plan: PlannerPlanData; style?: React.CSSProperties; language?: StudioUiLanguage }) {
  const zh = language === "zh";
  const [selectedMember, setSelectedMember] = useState<PlannerPlanData["roster"][number] | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setMounted(true), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const rationaleText = plan.rationale?.trim() ?? "";
  const intentText = plan.intent?.trim() ?? "";
  const memberCount = plan.roster.length;

  if (memberCount === 0 && !rationaleText && !intentText) return null;

  return (
    <>
      <div
        style={{
          border: "1px solid var(--border-default)",
          borderRadius: "var(--radius-lg)",
          background: "var(--bg-surface)",
          padding: "10px 12px",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-2)",
          ...style,
        }}
      >
        {memberCount > 0 ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-1)",
              fontSize: "var(--text-xs-size)",
              fontWeight: 600,
              color: "var(--text-tertiary)",
              textTransform: "uppercase",
              letterSpacing: "0.06em",
            }}
          >
            <span>{zh ? "团队" : "Team"}</span>
            <span aria-hidden>·</span>
            <span>
              {memberCount} {zh ? "个角色" : memberCount === 1 ? "role" : "roles"}
            </span>
          </div>
        ) : null}
        {intentText ? (
          <div
            style={{
              fontSize: "var(--text-sm-size)",
              lineHeight: "var(--text-sm-line)",
              color: "var(--text-primary)",
              fontWeight: 500,
              letterSpacing: "-0.005em",
            }}
          >
            {intentText}
          </div>
        ) : null}
        {memberCount > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {plan.roster.map((member) => (
              <RosterRow key={`${member.personaKey}-${member.mission}`} language={language} member={member} onClick={() => setSelectedMember(member)} />
            ))}
          </div>
        ) : null}
        {rationaleText ? <RationaleDisclosure language={language} text={rationaleText} /> : null}
      </div>

      {mounted && selectedMember ? createPortal(<BadgeOverlay language={language} member={selectedMember} onClose={() => setSelectedMember(null)} />, document.body) : null}
    </>
  );
}

function RosterRow({ member, onClick, language }: { member: PlannerPlanData["roster"][number]; onClick: () => void; language: StudioUiLanguage }) {
  const theme = plannerPersonaTheme(member.personaKey);
  const label = plannerPersonaLabel(member.personaKey, language);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={language === "zh" ? `查看${label}的职责` : `View ${label} role details`}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") onClick();
      }}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-2)",
        padding: "4px var(--space-1)",
        minWidth: 0,
        cursor: "pointer",
        borderRadius: "var(--radius-sm)",
        transition: "background 120ms ease-out",
      }}
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLDivElement).style.background = "var(--bg-subtle)";
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLDivElement).style.background = "";
      }}
    >
      <div
        style={{
          width: 22,
          height: 22,
          borderRadius: "var(--radius-full)",
          background: theme.avatarBg,
          color: theme.avatarFg,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 10,
          fontWeight: 700,
          flexShrink: 0,
        }}
      >
        {plannerPersonaInitial(member.personaKey)}
      </div>
      <span
        style={{
          fontSize: "var(--text-xs-size)",
          fontWeight: 600,
          color: "var(--text-primary)",
          flexShrink: 0,
        }}
      >
        {label}
      </span>
      <span aria-hidden style={{ color: "var(--text-tertiary)", fontSize: "var(--text-xs-size)", flexShrink: 0 }}>
        ·
      </span>
      <span
        title={member.mission}
        style={{
          fontSize: "var(--text-xs-size)",
          lineHeight: "var(--text-xs-line)",
          color: "var(--text-secondary)",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          minWidth: 0,
          flex: 1,
        }}
      >
        {member.mission}
      </span>
    </div>
  );
}

function RationaleDisclosure({ text, language }: { text: string; language: StudioUiLanguage }) {
  return (
    <details
      style={{
        borderTop: "1px solid var(--border-default)",
        paddingTop: "var(--space-2)",
        marginTop: "var(--space-1)",
      }}
    >
      <summary
        style={{
          cursor: "pointer",
          fontSize: "var(--text-xs-size)",
          fontWeight: 500,
          color: "var(--text-tertiary)",
          listStyle: "none",
          userSelect: "none",
          letterSpacing: "-0.005em",
        }}
      >
        {language === "zh" ? "分工原因" : "Why this split"}
      </summary>
      <div
        style={{
          marginTop: "var(--space-2)",
          fontSize: "var(--text-xs-size)",
          lineHeight: "var(--text-xs-line)",
          color: "var(--text-secondary)",
          letterSpacing: "-0.005em",
        }}
      >
        {text}
      </div>
    </details>
  );
}

export type { PlannerPlanData } from "./planner/plan-data";
export { parsePlannerPlanFile } from "./planner/plan-data";
