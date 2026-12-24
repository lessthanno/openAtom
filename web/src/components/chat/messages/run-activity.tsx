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
import { hasMeaningfulStudioActivity, isMeaningfulStudioThinking } from "./message-content";
import { StudioActivityTimeline } from "./activity-timeline";

function formatStudioDuration(durationMs?: number): string | null {
  if (durationMs === undefined) return null;
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

function isStudioGenericLiveWait(text: string): boolean {
  return /^(?:正在思考|正在处理|Thinking|Working)[.…]*$/i.test(text.trim());
}

function StudioLiveElapsed({ startedAt }: { startedAt?: number }) {
  const [seconds, setSeconds] = useState(() => (startedAt ? Math.max(1, Math.floor((Date.now() - startedAt) / 1000)) : 0));

  useEffect(() => {
    const taskStartedAt = startedAt ?? Date.now();
    let timer: number | null = null;
    const update = () => {
      setSeconds(Math.max(1, Math.floor((Date.now() - taskStartedAt) / 1000)));
      timer = window.setTimeout(update, 1000);
    };
    update();
    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [startedAt]);

  return <>{seconds > 0 ? `Elapsed ${formatStudioDuration(seconds * 1000)}` : "Elapsed"}</>;
}

export function StudioRunActivity({
  loading,
  phase,
  thinking,
  thinkingDurationMs,
  toolCalls,
  activityEvents,
  isLast,
  onOpenFile,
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
  onOpenFile?: (path: string) => void;
  responseLanguage?: StudioUiLanguage;
  turnStartedAt?: number;
  turnStatus?: ChatMessage["turnStatus"];
  editedFiles?: ReactNode;
  children?: ReactNode;
}) {
  const processEvents = activityEvents?.filter((event) => !isStudioLivePhaseActivity(event));

  const running = isLast && loading && !turnStatus;
  const failed = !running && turnStatus === "failed";
  const cancelled = !running && turnStatus === "cancelled";
  const hasOrderedActivity = Boolean(processEvents?.length);
  const hasProcess = hasMeaningfulStudioActivity({ activityEvents: processEvents, thinking, toolCalls });
  const completed = !running && !failed && !cancelled && turnStatus === "completed";
  const terminal = failed || cancelled || completed;
  // Completion defaults to a closed transcript, including restored history.
  // Manual disclosure is retained within that state as more events arrive.
  const [disclosure, setDisclosure] = useState<{ completed: boolean; open: boolean } | null>(null);
  const open = disclosure?.completed === completed ? disclosure.open : !completed;
  const canToggleProcess = hasProcess || Boolean(editedFiles);

  if (cancelled && !hasProcess) {
    if (!children) return null;
    return <div className="x-studio-cancelled-copy m-0 px-0 py-0.5 pb-2 text-sm leading-[1.6] text-[var(--text-secondary)]">{children}</div>;
  }

  if (!terminal && !hasProcess && !running) {
    if (!children) return null;
    return <>{children}</>;
  }

  const duration = formatStudioDuration(thinkingDurationMs);
  const terminalLabel = failed ? "Failed" : cancelled ? "Stopped" : completed ? "Completed" : null;
  const label = terminalLabel ? (duration ? `${terminalLabel} · ${duration}` : terminalLabel) : duration;
  const headerLabel = running ? null : label || (canToggleProcess ? (cancelled ? "Stopped" : failed ? "Failed" : completed ? "Completed" : null) : null);
  const showRunHeader = running || Boolean(headerLabel);
  const orderedEvents = hasOrderedActivity
    ? processEvents
    : toolCalls && toolCalls.length > 0
      ? toolCalls.map((tool, index) => ({
          id: tool.id ?? `legacy-tool-${index}`,
          kind: "tool" as const,
          ...(tool.id ? { toolCallId: tool.id } : {}),
          name: tool.name,
          state: tool.state,
          meta: tool.meta,
        }))
      : undefined;
  const timelineEvents = orderedEvents;
  const timeline = projectStudioActivityTimeline(timelineEvents ?? []);
  const hasRunningTool = Boolean(
    timelineEvents?.some((event) => event.kind === "tool" && event.state === "running") || toolCalls?.some((tool) => tool.state === "running")
  );
  const livePhase = parseStudioLivePhase(phase, responseLanguage, Boolean(timelineEvents?.length));
  const liveStatusText = running
    ? hasRunningTool && isStudioGenericLiveWait(livePhase.text)
      ? null
      : isStudioKernelProgressCopy(livePhase.text)
        ? null
        : livePhase.text
    : null;
  const visibleThinking = sanitizeStudioActivityNarration(thinking ?? "").trim();
  const showProcessPane = running || Boolean(editedFiles) || Boolean(timeline.groups.length) || isMeaningfulStudioThinking(visibleThinking);

  return (
    <div
      className={`x-studio-run m-0 ${running ? "is-running" : failed ? "is-failed" : cancelled ? "is-cancelled" : completed ? "is-complete pb-0" : "is-pending"}`}
    >
      {showRunHeader ? (
        <button
          type="button"
          className={`x-studio-run-summary flex min-h-9 w-full items-center gap-2 border-0 border-b border-[var(--border-default)] bg-transparent px-0 pt-1.5 pb-2.5 text-left text-[15px] text-[var(--text-tertiary)] ${canToggleProcess ? "cursor-pointer hover:text-[var(--text-secondary)]" : "cursor-default"} ${completed ? "disabled:hidden" : ""}`}
          onClick={() => canToggleProcess && setDisclosure({ completed, open: !open })}
          aria-expanded={canToggleProcess ? open : undefined}
          disabled={!canToggleProcess}
        >
          <span className="x-studio-run-label inline-flex min-w-0 flex-[0_1_auto] items-baseline gap-2">
            <span key={running ? "elapsed" : headerLabel} className="x-sse-phase min-w-0 animate-[x-sse-phase-in_180ms_var(--ease-out)_both] truncate" aria-live="polite">
              {running ? <StudioLiveElapsed startedAt={turnStartedAt} /> : headerLabel}
            </span>
          </span>
          {canToggleProcess ? <span className={`x-studio-run-chevron size-[7px] shrink-0 border-r-[1.5px] border-b-[1.5px] border-current transition-transform duration-150 ${open ? "translate-y-[-1px] rotate-45" : "-rotate-45"}`} aria-hidden="true" /> : null}
        </button>
      ) : null}
      {showProcessPane ? (
        <div className={`x-studio-run-collapse grid transition-[grid-template-rows,opacity] duration-200 ${open ? "is-open grid-rows-[1fr] overflow-visible opacity-100" : "grid-rows-[0fr] overflow-hidden opacity-0"}`} aria-hidden={!open} inert={!open}>
          <div className={`x-studio-run-body flex min-h-0 flex-col gap-2 ${open ? "overflow-visible pt-[18px] pb-1.5" : "overflow-hidden"}`}>
            {!hasOrderedActivity && isMeaningfulStudioThinking(visibleThinking) && <div className="x-studio-thinking-text text-sm leading-[1.55] whitespace-pre-wrap text-[var(--text-tertiary)]">{visibleThinking}</div>}
            {timelineEvents ? <StudioActivityTimeline events={timelineEvents} onOpenFile={onOpenFile} responseLanguage={responseLanguage} /> : null}
            {editedFiles}
            {liveStatusText ? (
              <div className="x-studio-live-tail flex w-full min-w-0 items-center gap-[9px] pt-2.5 pb-1 text-[14.5px] leading-[1.5]" role="status" aria-live="polite" aria-busy="true">
                <span className="x-studio-progress-indicator size-2 shrink-0 animate-[x-studio-progress-pulse_1.4s_ease-in-out_infinite] rounded-full bg-[var(--brand)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--brand)_14%,transparent)]" aria-hidden="true" />
                <span className="x-studio-live-tail-text inline-block max-w-full">{liveStatusText}</span>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {children}
    </div>
  );
}
