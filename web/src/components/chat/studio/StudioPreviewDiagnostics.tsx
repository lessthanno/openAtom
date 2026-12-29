"use client";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

import { localizeLegacyStudioChromeCopy } from "@/lib/studioLegacyChromeCopy";
import { useState } from "react";

export interface StudioPreviewDiagnostic {
  code?: string;
  diagnosticId?: string;
  stage?: string;
}

/** Only public display fields belong here; never pass raw runtime logs. */
export function StudioPreviewDiagnostics({
  language,
  title,
  detail,
  error,
  onRetry,
}: {
  language?: StudioUiLanguage;
  title: string;
  detail: string;
  error: StudioPreviewDiagnostic;
  onRetry?: () => void;
}) {
  const zh = language === "zh";
  const lastStep = localizeLegacyStudioChromeCopy(error.stage, language);
  const [copyFeedback, setCopyFeedback] = useState("");
  const copyDiagnostics = async () => {
    const text = [
      title,
      detail,
      error.stage && `${zh ? "上一步 " : "Last step: "}${lastStep}`,
      error.code && `${zh ? "错误代码 " : "Error code: "}${error.code}`,
      error.diagnosticId && `${zh ? "诊断编号 " : "Diagnostic ID: "}${error.diagnosticId}`,
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopyFeedback(zh ? "已复制诊断信息" : "Diagnostics copied");
    } catch {
      setCopyFeedback(zh ? "复制失败，请展开诊断信息并手动选择文本。" : "Copy failed. Expand diagnostics and select the text manually.");
    }
  };
  return (
    <div className="x-studio-preview-diagnostics w-full text-center">
      {detail && <p className="m-0 text-[13px] text-[var(--text-secondary)]">{detail}</p>}
      <div className="x-studio-environment-actions mt-3 flex flex-wrap justify-center gap-2">
        {onRetry && (
          <button type="button" className="min-h-11 rounded-lg bg-[var(--text-primary)] px-4 text-xs text-white" onClick={onRetry}>
            {zh ? "重试预览" : "Retry preview"}
          </button>
        )}
        <button type="button" className="min-h-11 px-3 text-xs text-[var(--text-secondary)]" onClick={copyDiagnostics}>
          {zh ? "复制诊断信息" : "Copy diagnostics"}
        </button>
      </div>
      {(error.stage || error.code || error.diagnosticId) && (
        <details className="x-studio-preview-diagnostic-details mt-4 text-left text-xs text-[var(--text-secondary)]">
          <summary className="cursor-pointer py-2">{zh ? "诊断信息" : "Diagnostics"}</summary>
          <dl className="x-studio-environment-diagnostics mt-2 grid gap-3 pt-4 text-xs">
            {error.stage && (
              <div>
                <dt className="mb-1 text-[var(--text-secondary)]">{zh ? "上一步" : "Last step"}</dt>
                <dd>{lastStep}</dd>
              </div>
            )}
            {error.code && (
              <div>
                <dt className="mb-1 text-[var(--text-secondary)]">{zh ? "错误代码" : "Error code"}</dt>
                <dd>{error.code}</dd>
              </div>
            )}
            {error.diagnosticId && (
              <div>
                <dt className="mb-1 text-[var(--text-secondary)]">{zh ? "诊断编号" : "Diagnostic ID"}</dt>
                <dd>{error.diagnosticId}</dd>
              </div>
            )}
          </dl>
        </details>
      )}
      {copyFeedback && (
        <span className="x-studio-environment-copy-feedback text-xs text-[var(--text-secondary)]" role="status">
          {copyFeedback}
        </span>
      )}
    </div>
  );
}
