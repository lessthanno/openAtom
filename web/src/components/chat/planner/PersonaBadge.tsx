import { useEffect, useRef, useState } from "react";
import { type PlannerPlanData } from "./plan-data";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { plannerPersonaTheme, plannerPersonaLabel, plannerPersonaInitial } from "./persona";

const BADGE_KEYFRAMES = `
@keyframes badge-drop {
  0%   { transform: translateY(-560px) rotate(-22deg); opacity: 0; }
  38%  { opacity: 1; }
  48%  { transform: translateY(0px) rotate(-11deg); }
  62%  { transform: translateY(0px) rotate(7deg); }
  73%  { transform: translateY(0px) rotate(-4.5deg); }
  82%  { transform: translateY(0px) rotate(2.5deg); }
  89%  { transform: translateY(0px) rotate(-1.2deg); }
  94%  { transform: translateY(0px) rotate(0.6deg); }
  98%  { transform: translateY(0px) rotate(-0.2deg); }
  100% { transform: translateY(0px) rotate(0deg); opacity: 1; }
}
@keyframes badge-fly-up {
  0%   { transform: translateY(0px) rotate(0deg); opacity: 1; }
  18%  { transform: translateY(0px) rotate(4deg); opacity: 1; }
  100% { transform: translateY(-560px) rotate(-20deg); opacity: 0; }
}
@keyframes backdrop-fade-in {
  from { background: rgba(18,16,14,0); }
  to   { background: rgba(18,16,14,0.60); }
}
@keyframes backdrop-fade-out {
  from { background: rgba(18,16,14,0.60); }
  to   { background: rgba(18,16,14,0); }
}
`;

const CLOSE_DURATION = 480;

export function BadgeOverlay({ member, onClose, language = "en" }: { member: PlannerPlanData["roster"][number]; onClose: () => void; language?: StudioUiLanguage }) {
  const [animate, setAnimate] = useState(false);
  const [closing, setClosing] = useState(false);
  const injected = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerClose = () => {
    if (closing) return;
    setClosing(true);
    closeTimer.current = setTimeout(onClose, CLOSE_DURATION);
  };

  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!injected.current) {
      injected.current = true;
      if (!document.getElementById("planner-badge-kf")) {
        const el = document.createElement("style");
        el.id = "planner-badge-kf";
        el.textContent = BADGE_KEYFRAMES;
        document.head.appendChild(el);
      }
    }
    const raf = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") triggerClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing]);

  const theme = plannerPersonaTheme(member.personaKey);
  const label = plannerPersonaLabel(member.personaKey, language);
  const key = member.personaKey.trim().toUpperCase();

  return (
    <div
      onClick={triggerClose}
      role="dialog"
      aria-modal="true"
      aria-label={language === "zh" ? `${label}的职责` : `${label} role details`}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        animation: closing ? `backdrop-fade-out ${CLOSE_DURATION}ms ease-in forwards` : "backdrop-fade-in 220ms ease-out forwards",
      }}
    >
      {/* Anchor wrapper — pinned to viewport top, horizontally centered.
          Pivot of the swing lives here at (50%, 0) of the viewport. */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: "50%",
          transform: "translateX(-50%)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
        }}
      >
        {/* Badge assembly — pivots from viewport top */}
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            transformOrigin: "top center",
            animation: closing
              ? `badge-fly-up ${CLOSE_DURATION}ms cubic-bezier(0.4, 0, 0.8, 0.2) forwards`
              : animate
                ? "badge-drop 1.5s cubic-bezier(0.36, 0.07, 0.19, 0.97) forwards"
                : "none",
            opacity: animate ? undefined : 0,
          }}
        >
          {/* Lanyard string — runs from viewport top down to the clip bar */}
          <div
            aria-hidden
            style={{
              width: 2,
              height: "calc(50vh - 168px)",
              minHeight: 80,
              background: theme.avatarBg,
              flexShrink: 0,
            }}
          />

          {/* Clip bar */}
          <div
            aria-hidden
            style={{
              width: 54,
              height: 15,
              background: theme.avatarBg,
              borderRadius: "3px 3px 2px 2px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {/* Slot opening */}
            <div
              style={{
                width: 17,
                height: 8,
                background: "rgba(255,255,255,0.13)",
                borderRadius: 2,
              }}
            />
          </div>

          {/* ID Card */}
          <div
            style={{
              width: 278,
              background: "linear-gradient(175deg, #F4F2EF 0%, #FFFFFF 22%)",
              borderRadius: 22,
              boxShadow: "0 24px 72px rgba(18,16,14,0.55), 0 6px 20px rgba(18,16,14,0.25)",
              padding: "20px 20px 18px",
              display: "flex",
              flexDirection: "column",
              gap: 0,
            }}
          >
            {/* Top tag pill */}
            <div style={{ marginBottom: 18 }}>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: "3px 10px",
                  background: theme.avatarBg,
                  color: theme.avatarFg,
                  borderRadius: "var(--radius-full)",
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: "0.04em",
                }}
              >
                {key}
              </span>
            </div>

            {/* Square avatar */}
            <div style={{ marginBottom: 16 }}>
              <div
                style={{
                  width: 80,
                  height: 80,
                  background: theme.avatarBg,
                  borderRadius: 14,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: theme.avatarFg,
                  fontSize: 36,
                  fontWeight: 800,
                  letterSpacing: "-0.02em",
                  userSelect: "none",
                }}
              >
                {plannerPersonaInitial(member.personaKey)}
              </div>
            </div>

            {/* Role title */}
            <div
              style={{
                fontSize: 21,
                fontWeight: 700,
                color: "var(--text-primary)",
                lineHeight: 1.25,
                letterSpacing: "-0.02em",
                marginBottom: 6,
              }}
            >
              {label}
            </div>

            {/* Mission tagline */}
            <div
              style={{
                fontSize: "var(--text-sm-size)",
                lineHeight: "var(--text-sm-line)",
                color: "var(--text-secondary)",
                marginBottom: 18,
                letterSpacing: "-0.005em",
              }}
            >
              {member.mission}
            </div>

            {/* Dashed divider */}
            <div
              aria-hidden
              style={{
                borderTop: "1.5px dashed var(--border-default)",
                marginBottom: 14,
              }}
            />

            {/* Bottom row */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--space-2)",
              }}
            >
              <span
                style={{
                  fontSize: 17,
                  fontWeight: 800,
                  color: "var(--text-primary)",
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                }}
              >
                {label}
              </span>
              <button
                onClick={triggerClose}
                style={{
                  padding: "5px 13px",
                  background: theme.avatarBg,
                  color: theme.avatarFg,
                  border: "none",
                  borderRadius: "var(--radius-full)",
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: "0.02em",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                {language === "zh" ? "关闭" : "Close"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
