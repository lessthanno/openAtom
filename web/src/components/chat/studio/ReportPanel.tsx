"use client";

import { useAppResource } from "@/lib/useAppResource";

interface BuildReport {
  status: string;
  startedAt: string;
  durationMs: number | null;
  steps: Array<{ id: string; label: string; status: string; durationMs: number | null }>;
  checks: Array<{ id: string; label: string; status: string; evidence: string[] }>;
  files: { total: number; additions: number; deletions: number; items: Array<{ path: string; action: string; additions: number; deletions: number }> };
}

const STATUS: Record<string, { label: string; tone: "ok" | "bad" | "idle" }> = {
  passed: { label: "Passed", tone: "ok" },
  completed: { label: "Completed", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
  blocked: { label: "Not run", tone: "bad" },
  cancelled: { label: "Stopped", tone: "idle" },
  not_applicable: { label: "N/A", tone: "idle" },
  pending: { label: "Pending", tone: "idle" },
  running: { label: "Running", tone: "idle" },
  verifying: { label: "Verifying", tone: "idle" },
};

const ACTION_LABEL: Record<string, string> = { added: "Added", created: "Added", modified: "Modified", deleted: "Deleted" };

function StatusTag({ status }: { status: string }) {
  const meta = STATUS[status] ?? { label: "Running", tone: "idle" };
  const tone = meta.tone === "ok" ? "text-[var(--success)]" : meta.tone === "bad" ? "text-[var(--danger)]" : "text-[var(--text-secondary)]";
  return <em className={`studio-report-status min-w-12 text-right text-[13px] not-italic ${tone}`}>{meta.label}</em>;
}

function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function headline(report: BuildReport): string {
  if (report.status === "completed") return "The latest build passed verification";
  if (report.status === "failed") return "The latest build did not pass verification";
  if (report.status === "cancelled") return "The latest build was stopped";
  return "Building";
}

export function ReportPanel({ appId, refreshKey, building }: { appId: string; refreshKey: unknown; building: boolean }) {
  const { data, failed, reload } = useAppResource<{ report: BuildReport | null }>(
    `/api/app/${encodeURIComponent(appId)}/report`,
    refreshKey,
    building ? 5_000 : 0
  );
  const report = data?.report;

  return (
    <section className="studio-doc min-h-0 flex-1 overflow-y-auto bg-[var(--bg-surface)] px-[max(24px,calc((100%-720px)/2))] pt-8 pb-12 text-sm leading-[1.6] text-[var(--text-primary)] max-[768px]:px-4 max-[768px]:pt-5 max-[768px]:pb-8" aria-labelledby="report-title">
      <h2 id="report-title" className="m-0 text-xl leading-[1.4] font-[650]">{report ? headline(report) : "Report"}</h2>
      {failed && (
        <p className="studio-doc-error mt-5 text-[var(--danger)]" role="alert">
          Could not load the verification report.{" "}
          <button type="button" className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border-hover)] bg-[var(--bg-surface)] px-3 text-[13px]" onClick={reload}>
            Retry
          </button>
        </p>
      )}
      {!data && !failed && <p className="studio-doc-empty mt-5 text-[var(--text-secondary)]">Loading…</p>}
      {data && !report && <p className="studio-doc-empty mt-5 text-[var(--text-secondary)]">No verification report yet. It appears after a build starts.</p>}
      {report && (
        <>
          <p className="studio-doc-lead mt-1.5 text-[var(--text-secondary)]">
            {new Date(report.startedAt).toLocaleString("en-US", { hour12: false })}
            {report.durationMs !== null && ` · ${formatDuration(report.durationMs)}`}
          </p>
          <h3 className="mt-8 mb-1 text-sm font-[650]">Checks</h3>
          <ul className="studio-report-checks m-0 list-none p-0">
            {report.checks.map((check) => (
              <li key={check.id} className="border-t border-[var(--border-default)] py-3">
                <div className="flex items-center gap-3">
                  <strong className="flex-1 font-[550]">{check.label}</strong>
                  <StatusTag status={check.status} />
                </div>
                {check.evidence.map((line) => (
                  <p key={line} className="m-0 text-[13px] break-words text-[var(--text-secondary)]">{line}</p>
                ))}
              </li>
            ))}
          </ul>
          <h3 className="mt-8 mb-1 text-sm font-[650]">Steps</h3>
          <ol className="studio-report-steps m-0 list-none p-0">
            {report.steps.map((step) => (
              <li key={step.id} className="flex items-center gap-3 border-t border-[var(--border-default)] py-3">
                <span className="flex-1 font-[550]">{step.label}</span>
                <small className="text-xs text-[var(--text-secondary)] tabular-nums">{formatDuration(step.durationMs)}</small>
                <StatusTag status={step.status} />
              </li>
            ))}
          </ol>
          {report.files.total > 0 && (
            <details className="studio-report-files mt-8">
              <summary className="cursor-pointer font-[650]">
                {report.files.total} file{report.files.total === 1 ? "" : "s"} changed, +{report.files.additions} −{report.files.deletions}
              </summary>
              <ul className="m-0 list-none p-0">
                {report.files.items.map((file) => (
                  <li key={file.path} className="flex justify-between gap-4 py-1.5">
                    <code className="min-w-0 break-words font-[family-name:var(--font-mono)] text-xs">{file.path}</code>
                    <small className="text-xs text-[var(--text-secondary)] tabular-nums">
                      {ACTION_LABEL[file.action] ?? file.action} +{file.additions} −{file.deletions}
                    </small>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
