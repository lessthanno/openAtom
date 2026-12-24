"use client";

import { isPublishUnconfigured } from "./workspace/publish-state";
import { useEffect, useRef, useState } from "react";

export type PublishState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "auto_fixing" }
  | { phase: "rechecking" }
  | { phase: "publishing" }
  | { phase: "published"; publicId?: number; url?: string }
  | { phase: "blocked"; message: string }
  | { phase: "error"; message: string };

const BUSY_LABEL: Partial<Record<PublishState["phase"], string>> = {
  checking: "Checking whether publish can start",
  auto_fixing: "Fixing publish issues",
  rechecking: "Rechecking",
  publishing: "Deploying",
};

interface PublishMenuProps {
  /** Why publishing is unavailable right now, or null when it can start. */
  blockedReason: string | null;
  state: PublishState;
  onPublish: () => void;
  onCancel: () => void;
  onUnpublish: () => void;
  unpublishing: boolean;
  progressText?: string;
  progressLines: string[];
}

const triggerBase =
  "inline-flex h-[30px] min-h-[30px] items-center rounded-[9px] px-3.5 text-[13px] font-semibold focus-visible:outline-2 focus-visible:outline-[var(--brand)] focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 max-[640px]:px-[9px]";
const primaryBtn =
  "inline-flex min-h-9 items-center justify-center rounded-full bg-[var(--brand)] px-4 text-[13px] font-semibold text-[#f7f7ff] disabled:cursor-not-allowed disabled:opacity-50";
const secondaryBtn =
  "inline-flex min-h-9 items-center justify-center rounded-full border border-[var(--border-hover)] bg-[var(--bg-surface)] px-4 text-[13px] font-semibold text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50";

/** One button plus a panel that covers publish, progress, result and take-down. */
export function PublishMenu({ blockedReason, state, onPublish, onCancel, onUnpublish, unpublishing, progressText, progressLines }: PublishMenuProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLPreElement>(null);
  const busyLabel = BUSY_LABEL[state.phase];
  const missingConfiguration = (state.phase === "error" || state.phase === "blocked") && isPublishUnconfigured(state.message);
  const url = state.phase === "published" ? state.url : undefined;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [progressLines.length]);

  const close = () => {
    setOpen(false);
    setConfirming(false);
  };

  return (
    <div className="publish-menu relative" ref={wrapRef}>
      <button
        type="button"
        className={`publish-trigger ${triggerBase} ${url ? "is-live border border-[var(--border-hover)] bg-[var(--bg-surface)] text-[var(--text-primary)]" : "bg-[#262624] text-white"}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {busyLabel ? "Publishing…" : url ? "Published" : "Publish"}
      </button>
      {open && (
        <div
          className="publish-panel absolute top-[calc(100%+8px)] right-0 z-[60] grid w-[min(360px,calc(100vw-24px))] gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-[18px] text-sm leading-[1.6] shadow-[var(--shadow-lg)]"
          role="dialog"
          aria-label="Publish app"
        >
          {missingConfiguration ? (
            <p role="alert" className="m-0 text-[var(--text-secondary)]">
              Publishing isn’t set up for this workspace. Contact your administrator to enable it.
            </p>
          ) : busyLabel ? (
            <>
              <strong>{busyLabel}</strong>
              <p className="m-0 text-[var(--text-secondary)]" aria-live="polite">
                {progressText || "This usually takes 1 to 3 minutes. You can close this panel and keep browsing."}
              </p>
              {progressLines.length > 0 && (
                <details
                  className="min-w-0"
                  onToggle={() => {
                    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
                  }}
                >
                  <summary className="cursor-pointer text-xs text-[var(--text-secondary)]">Build logs</summary>
                  <pre
                    ref={logRef}
                    className="publish-log mt-2 mb-0 max-h-[180px] overflow-auto rounded-lg bg-[#1c1917] px-3 py-2.5 font-mono text-xs leading-[1.6] break-words whitespace-pre-wrap text-[#e7e5e2]"
                  >
                    {progressLines.join("\n")}
                  </pre>
                </details>
              )}
              <button type="button" className={secondaryBtn} onClick={onCancel}>
                Cancel publish
              </button>
            </>
          ) : url ? (
            <>
              <strong>App is live</strong>
              <a className="publish-url justify-self-start break-all text-[var(--brand)]" href={url} target="_blank" rel="noopener noreferrer">
                {url.replace(/^https?:\/\//, "")}
              </a>
              <div className="publish-row flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primaryBtn}
                  onClick={() => {
                    void navigator.clipboard.writeText(url).then(() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    });
                  }}
                >
                  {copied ? "Copied" : "Copy link"}
                </button>
                <button type="button" className={secondaryBtn} disabled={Boolean(blockedReason)} title={blockedReason ?? undefined} onClick={onPublish}>
                  Publish latest
                </button>
              </div>
              {confirming ? (
                <div className="publish-confirm grid gap-2.5 rounded-lg bg-[var(--danger-subtle)] px-3 py-2.5 break-words text-[#912018]" role="alert">
                  <span>The public link stops working immediately, and live data is deleted.</span>
                  <div className="publish-row flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="inline-flex min-h-9 items-center justify-center rounded-full bg-[#b42318] px-4 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={unpublishing}
                      onClick={onUnpublish}
                    >
                      {unpublishing ? "Taking offline…" : "Confirm unpublish"}
                    </button>
                    <button type="button" className={secondaryBtn} disabled={unpublishing} onClick={() => setConfirming(false)}>
                      Keep live
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className="publish-link justify-self-start bg-transparent p-0 text-[13px] font-medium text-[var(--text-secondary)]" onClick={() => setConfirming(true)}>
                  Unpublish
                </button>
              )}
            </>
          ) : (
            <>
              <strong>Publish as a standalone site</strong>
              <p className="m-0 text-[var(--text-secondary)]">Deploying creates a public URL anyone can open. Data lives on the app's own disk. Data entered in Preview is not copied over.</p>
              {(state.phase === "error" || state.phase === "blocked") && (
                <div className="publish-error grid gap-2.5 rounded-lg bg-[var(--danger-subtle)] px-3 py-2.5 break-words text-[#912018]" role="alert">
                  {state.message}
                </div>
              )}
              <button type="button" className={`${primaryBtn} justify-self-start`} disabled={Boolean(blockedReason)} onClick={onPublish}>
                {state.phase === "error" || state.phase === "blocked" ? "Publish again" : "Start publish"}
              </button>
              {blockedReason && <small className="text-[var(--text-secondary)]">{blockedReason}</small>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
