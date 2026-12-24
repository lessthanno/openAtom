import type { CodeTarget } from "@/components/chat/workspace/code-target";
import { useEffect, useState, type ReactNode } from "react";
import {
  isStudioLivePhaseActivity,
  projectStudioActivityTimeline,
  sanitizeStudioActivityNarration,
  isStudioKernelProgressCopy,
  type StudioUiLanguage,
} from "@/lib/studioActivityTimeline";
import { parseStudioLivePhase } from "@/lib/studioLivePhase";
import type { ChatMessage } from "@/lib/types";
import { isMeaningfulStudioThinking } from "./message-content";
import { StudioActivityTimeline } from "./activity-timeline";

function formatStudioDuration(durationMs?: number): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

function StudioLiveElapsed({ startedAt }: { startedAt?: number }) {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = formatStudioDuration(now - (startedAt ?? start));
  return elapsed ? <span className="shrink-0 text-[13px] tabular-nums" aria-live="off">{elapsed}</span> : null;
}

export function StudioRunActivity({
  loading,
  phase,
  thinking,
  thinkingDurationMs,
  toolCalls,
  activityEvents,
  isLast,
  onOpenCode,
  responseLanguage = "en",
  turnStartedAt,
  turnStatus,
  editedFiles,
  children,
}: {
  loading: boolean;
  phase?: string;
  thinking?: string;
  thinkingDurationMs?: number;
  toolCalls?: ChatMessage["toolCalls"];
  activityEvents?: ChatMessage["activityEvents"];
  isLast: boolean;
  onOpenCode?: (target: CodeTarget) => void;
  responseLanguage?: StudioUiLanguage;
  turnStartedAt?: number;
  turnStatus?: ChatMessage["turnStatus"];
  editedFiles?: ReactNode;
  children?: ReactNode;
}) {
  const running = isLast && loading && !turnStatus;
  const failed = turnStatus === "failed";
  const cancelled = turnStatus === "cancelled";
  const completed = turnStatus === "completed";
  const events = (activityEvents ?? []).filter((event) => event.kind !== "progress" && !isStudioLivePhaseActivity(event));
  // Restored turns may carry the same tool in both representations.
  const timelineEvents = events.some((event) => event.kind === "tool")
    ? events
    : [...events, ...(toolCalls ?? []).map((tool, index) => ({
        ...tool,
        id: tool.id ?? `legacy-tool-${index}`,
        kind: "tool" as const,
      }))];
  const { groups } = projectStudioActivityTimeline(timelineEvents);
  const stepCount = groups.reduce((sum, group) => sum + group.tools.length, 0);
  const visibleThinking = events.length ? "" : sanitizeStudioActivityNarration(thinking ?? "").trim();
  const showThinking = isMeaningfulStudioThinking(visibleThinking);
  const hasProcess = showThinking || groups.some((group) => group.tools.length || sanitizeStudioActivityNarration(group.narration?.content ?? "").trim());
  const canToggleProcess = hasProcess || Boolean(editedFiles);
  const [disclosure, setDisclosure] = useState<{ completed: boolean; open: boolean } | null>(null);
  const open = disclosure?.completed === completed ? disclosure.open : running || failed;

  if (cancelled && !hasProcess) {
    if (!children) return null;
    return <div className="x-studio-cancelled-copy py-0.5 pb-2 text-sm leading-[1.6] text-[var(--text-secondary)]">{children}</div>;
  }
  if (!running && !failed && !canToggleProcess) return <>{children}</>;

  const live = parseStudioLivePhase(phase, responseLanguage, hasProcess).text;
  const status = running
    ? isStudioKernelProgressCopy(live) ? "Working…" : live
    : failed ? "Failed" : cancelled ? "Stopped" : completed ? "Completed" : "Activity";
  const duration = formatStudioDuration(thinkingDurationMs);
  const summary = (
    <>
      {running && (
        <span className="x-studio-progress-indicator ml-1 size-2 shrink-0 rounded-full bg-[var(--brand)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--brand)_14%,transparent)] motion-safe:animate-[x-studio-progress-pulse_1.4s_ease-in-out_infinite]" aria-hidden="true" />
      )}
      <span className="x-sse-phase min-w-0 truncate font-medium" aria-live="polite">{status}</span>
      {running ? <StudioLiveElapsed startedAt={turnStartedAt} /> : (
        <>
          {stepCount > 0 && <span className="shrink-0 text-[13px]">· {stepCount} {stepCount === 1 ? "step" : "steps"}</span>}
          {duration && <span className="shrink-0 text-[13px] tabular-nums">· {duration}</span>}
        </>
      )}
    </>
  );
  const summaryClass = "x-studio-run-summary flex min-h-9 w-full min-w-0 items-center gap-2 py-1 text-left text-sm text-[var(--text-secondary)]";

  return (
    <div className={`x-studio-run ${running ? "is-running" : failed ? "is-failed" : cancelled ? "is-cancelled" : completed ? "is-complete" : "is-pending"}`}>
      {canToggleProcess ? (
        <button
          type="button"
          className={`${summaryClass} cursor-pointer hover:text-[var(--text-primary)]`}
          onClick={() => setDisclosure({ completed, open: !open })}
          aria-expanded={open}
        >
          {summary}
          <span className={`x-studio-run-chevron size-[7px] shrink-0 border-r-[1.5px] border-b-[1.5px] border-current transition-transform duration-150 ${open ? "-translate-y-px rotate-45" : "-rotate-45"}`} aria-hidden="true" />
        </button>
      ) : <div className={summaryClass}>{summary}</div>}
      {canToggleProcess && open && (
        <div className="x-studio-run-body flex min-w-0 flex-col gap-2 pt-2 pb-1.5">
          {showThinking && <div className="x-studio-thinking-text text-sm leading-[1.55] whitespace-pre-wrap text-[var(--text-tertiary)]">{visibleThinking}</div>}
          <StudioActivityTimeline groups={groups} onOpenCode={onOpenCode} responseLanguage={responseLanguage} />
          {editedFiles}
        </div>
      )}
      {children}
    </div>
  );
}
