"use client";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

import { localizeLegacyStudioChromeCopy } from "@/lib/studioLegacyChromeCopy";
import { useEffect, useState } from "react";
import { BrandMark } from "@/components/shared/BrandMark";
import { StudioPreviewDiagnostics, type StudioPreviewDiagnostic } from "./StudioPreviewDiagnostics";

interface StudioPreviewLoadingStateProps {
  language?: StudioUiLanguage;
  title: string;
  detail: string;
  overlay?: boolean;
  error?: StudioPreviewDiagnostic;
  onRetry?: () => void;
  stage?: "environment" | "files" | "preview";
  active?: boolean;
}

function PreviewElapsedTime({ language }: { language?: StudioUiLanguage }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return elapsed >= 10 ? <span aria-hidden="true"> · {elapsed}{language === "zh" ? " 秒" : "s"}</span> : null;
}

/** Preview owns one short runtime status; conversation owns narration and files. */
export function StudioPreviewLoadingState({ language, title, detail, overlay = false, error, onRetry, stage, active = true }: StudioPreviewLoadingStateProps) {
  title = localizeLegacyStudioChromeCopy(title, language);
  detail = localizeLegacyStudioChromeCopy(detail, language);
  return (
    <div
      className={`x-studio-preview-loading flex min-h-0 items-start justify-center overflow-auto bg-[#f6f6f5] px-5 py-8 text-[var(--color-ink)] ${overlay ? "is-overlay absolute inset-0 z-[2]" : "relative flex-1"}${error ? " is-error" : ""}`}
      data-stage={stage}
    >
      <div className="x-studio-preview-process my-auto w-[min(560px,100%)] text-left">
        <div className="x-studio-preview-process-brand mb-3 flex justify-center">
          <span className="x-studio-preview-loading-mark inline-flex items-center justify-center p-1">
            <BrandMark size={44} hiddenLabel={false} />
          </span>
        </div>
        <div className="x-studio-preview-process-copy text-center" role={error ? "alert" : "status"} aria-live="polite" aria-label={title}>
          {error && <h2 className="x-studio-preview-loading-title mt-0 mb-2 text-sm font-semibold leading-[1.4]">{title}</h2>}
          {!error && (
            <div className="x-studio-preview-loading-detail inline-flex min-h-6 items-center justify-center gap-2 text-[13px] text-[var(--text-secondary)]">
              {active && <span className="x-studio-preview-loading-spinner size-4 shrink-0 animate-[x-studio-run-spin_850ms_linear_infinite] rounded-full border-2 border-[color-mix(in_srgb,var(--color-ink)_12%,transparent)] border-t-[var(--color-ink)]" aria-hidden />}
              <span>{detail || title}</span>
              {active && <PreviewElapsedTime language={language} key={detail || title} />}
            </div>
          )}
        </div>
        {error && (
          <StudioPreviewDiagnostics language={language} key={`${error.code}:${error.diagnosticId}:${error.stage}`} title={title} detail={detail} error={error} onRetry={onRetry} />
        )}
      </div>
    </div>
  );
}
