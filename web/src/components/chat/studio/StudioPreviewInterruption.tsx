import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import type { StudioProblem } from "@/lib/studioLifecycle";
import { StudioPreviewDiagnostics } from "./StudioPreviewDiagnostics";

interface StudioPreviewInterruptionProps {
  language?: StudioUiLanguage;
  publishing: boolean;
  problem?: Pick<StudioProblem, "title" | "message" | "action" | "diagnosticId"> & Partial<Pick<StudioProblem, "code">>;
  lastStep?: string;
  onRetry: () => void;
}

/** An inline notice above the retained preview; never a modal overlay. */
export function StudioPreviewInterruption({ language, publishing, problem, onRetry, lastStep }: StudioPreviewInterruptionProps) {
  if (publishing && !problem) return null;
  return (
    <div className="x-studio-preview-problem flex shrink-0 flex-wrap items-center justify-between gap-4 px-4 py-3.5" role="status" aria-live="polite">
      <span className="grid min-w-0 gap-0.5 text-xs leading-[1.4] text-[var(--color-ink-2)]">
        <strong className="text-[13px] leading-[1.5] text-[var(--color-ink)]">{problem?.title ?? (language === "zh" ? "正在重新连接预览…" : "Reconnecting preview…")}</strong>
        {problem?.code === "PREVIEW_VERIFICATION_INCOMPLETE" && <span>{problem.message}</span>}
        {!problem && <span>{language === "zh" ? "当前显示上一次预览，重新连接后即可操作。" : "Showing the last preview. It becomes interactive after reconnect."}</span>}
      </span>
      {problem && (
        <StudioPreviewDiagnostics
          language={language}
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
