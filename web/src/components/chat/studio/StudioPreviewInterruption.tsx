import type { StudioProblem } from "@/lib/studioLifecycle";
import { StudioPreviewDiagnostics } from "./StudioPreviewDiagnostics";

interface StudioPreviewInterruptionProps {
  publishing: boolean;
  problem?: Pick<StudioProblem, "title" | "message" | "action" | "diagnosticId"> & Partial<Pick<StudioProblem, "code">>;
  lastStep?: string;
  onRetry: () => void;
}

/** An inline notice above the retained preview; never a modal overlay. */
export function StudioPreviewInterruption({ publishing, problem, onRetry, lastStep }: StudioPreviewInterruptionProps) {
  if (publishing && !problem) return null;
  return (
    <div className="x-studio-preview-problem flex shrink-0 flex-wrap items-center justify-between gap-4 px-4 py-3.5" role="status" aria-live="polite">
      <span className="grid min-w-0 gap-0.5 text-xs leading-[1.4] text-[var(--color-ink-2)]">
        <strong className="text-[13px] leading-[1.5] text-[var(--color-ink)]">{problem?.title ?? "Reconnecting preview…"}</strong>
        {problem?.code === "PREVIEW_VERIFICATION_INCOMPLETE" && <span>{problem.message}</span>}
        {!problem && <span>Showing the last preview. It becomes interactive after reconnect.</span>}
      </span>
      {problem && (
        <StudioPreviewDiagnostics
          key={`${problem.code}:${problem.diagnosticId}:${lastStep}`}
          title={problem.title}
          detail={problem.message}
          error={{ code: problem.code, diagnosticId: problem.diagnosticId, stage: lastStep }}
          onRetry={problem.action === "retry-preview" ? onRetry : undefined}
        />
      )}
    </div>
  );
}
