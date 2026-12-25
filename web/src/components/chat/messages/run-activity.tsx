import type { CodeTarget } from "@/components/chat/workspace/code-target";
import { useEffect, useState, type ReactNode } from "react";
import {
  projectStudioActivityTimeline,
  type StudioUiLanguage,
} from "@/lib/studioActivityTimeline";
import { studioLiveAction } from "@/lib/studioLivePhase";
import type { ChatMessage } from "@/lib/types";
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

// A sibling of the scroll viewport. Tool output and an expanded transcript
// cannot push the current action out of sight or start a second clock.
export function StudioLiveTail({ message, phase, startedAt, stopping, submitting, deciding }: {
  message?: ChatMessage;
  phase?: string;
  startedAt?: number;
  stopping?: boolean;
  submitting?: boolean;
  deciding?: boolean;
}) {
  const current = !submitting && message?.role === "assistant" ? message : undefined;
  if (current?.turnStatus) return null;
  const waiting = deciding || current?.planDraft?.status === "awaiting_approval" ||
    (!current?.planDraft && !current?.answers && !current?.skippedQuestions && current?.questions?.some(q => q.id !== "__plan__"));
  if (waiting && !stopping) return null;
  const action = stopping ? "Stopping…" : submitting ? "Sending request…" : studioLiveAction(current?.activityEvents, phase);
  return (
    <div className="x-studio-live-tail flex min-h-8 shrink-0 items-center gap-2 px-5 py-1 text-[13px] text-[var(--text-secondary)]">
      <span aria-hidden="true" className="size-3.5 shrink-0 rounded-full border-2 border-black/10 border-t-current motion-safe:animate-spin" />
      <span role="status" className="min-w-0 flex-1 truncate" title={action}>{action}</span>
      <StudioLiveElapsed startedAt={startedAt ?? current?.turnStartedAt} />
    </div>
  );
}

export function StudioRunActivity({
  loading,
  thinkingDurationMs,
  toolCalls,
  activityEvents,
  isLast,
  onOpenCode,
  responseLanguage = "en",
  turnStatus,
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
  children?: ReactNode;
}) {
  const running = isLast && loading && !turnStatus;
  const failed = turnStatus === "failed";
  const cancelled = turnStatus === "cancelled";
  const completed = turnStatus === "completed";
  const events = activityEvents ?? [];
  // Restored turns may carry the same tool in both representations.
  const timelineEvents = events.some((event) => event.kind === "tool")
    ? events
    : [...events, ...(toolCalls ?? []).map((tool, index) => ({
        ...tool,
        id: tool.id ?? `legacy-tool-${index}`,
        kind: "tool" as const,
      }))];
  const { groups: history } = projectStudioActivityTimeline(timelineEvents);
  // Keep the current status in the live tail until the next event arrives.
  const last = history.at(-1);
  const groups = running && last && !last.tools.length && last.narration?.content === studioLiveAction(events)
    ? history.slice(0, -1) : history;
  // Only public event narration belongs in the activity log.
  const stepCount = groups.length;
  const canToggleProcess = stepCount > 0;
  const [disclosure, setDisclosure] = useState<{ status: typeof turnStatus; open: boolean } | null>(null);
  const open = disclosure && disclosure.status === turnStatus ? disclosure.open : running;

  if (!canToggleProcess && !failed && !cancelled) return <>{children}</>;
  const steps = stepCount + (stepCount === 1 ? " step" : " steps");
  const status = failed ? "Failed" : cancelled ? "Stopped" : completed ? "Processed " + steps : steps;
  const duration = turnStatus && formatStudioDuration(thinkingDurationMs);
  const summary = (
    <>
      <span className="min-w-0 truncate font-medium">{status}</span>
      {duration && <span className="shrink-0 text-[13px] tabular-nums">· {duration}</span>}
    </>
  );
  const summaryClass = "x-studio-run-summary flex min-h-9 w-full min-w-0 items-center gap-2 py-1 text-left text-sm text-[var(--text-secondary)]";

  return (
    <div className={`x-studio-run ${running ? "is-running" : failed ? "is-failed" : cancelled ? "is-cancelled" : completed ? "is-complete" : "is-pending"}`}>
      {canToggleProcess ? (
        <button
          type="button"
          className={`${summaryClass} cursor-pointer hover:text-[var(--text-primary)]`}
          onClick={() => setDisclosure({ status: turnStatus, open: !open })}
          aria-expanded={open}
        >
          {summary}
          <span className={`x-studio-run-chevron size-[7px] shrink-0 border-r-[1.5px] border-b-[1.5px] border-current transition-transform duration-150 ${open ? "-translate-y-px rotate-45" : "-rotate-45"}`} aria-hidden="true" />
        </button>
      ) : <div className={summaryClass}>{summary}</div>}
      {canToggleProcess && open && (
        <div className="x-studio-run-body flex min-w-0 flex-col gap-2 pt-2 pb-1.5">
          <StudioActivityTimeline groups={groups} onOpenCode={onOpenCode} responseLanguage={responseLanguage} />
        </div>
      )}
      {children}
    </div>
  );
}
