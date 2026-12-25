"use client";

import { isPublishUnconfigured } from "./workspace/publish-state";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

export const PublishPanelContext = createContext<[boolean, Dispatch<SetStateAction<boolean>>] | null>(null);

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

function publicMessage(text: string) {
  if (/publishing capacity is full|machines?.{0,100}(limit|quota|billing)|(limit|quota|maximum|more than|up to).{0,100}machines?/is.test(text))
    return "Publishing capacity is full. You can still preview and export your app. Please try again later.";
  return /flyctl|fly deploy|https?:|organization|\borg\b|trace.?id|request.?id|token|bearer|secret|billing|\[deploy\]/i.test(text)
    ? "Publishing failed. Please try again later." : text;
}

// Historical streams can contain arbitrary CLI chunks, including partial credentials.
const publicLog = /^(?:compiling|ready|Publishing the app…|Publish checks passed|Publish started\.|Pre-publish checks passed|Packaging the app…|Transferring the build…|Saving the live URL…)$/i;

const triggerBase =
  "inline-flex h-[30px] min-h-[30px] items-center rounded-[9px] px-3.5 text-[13px] font-semibold focus-visible:outline-2 focus-visible:outline-[var(--brand)] focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 max-[640px]:px-[9px]";
const primaryBtn =
  "inline-flex min-h-9 items-center justify-center rounded-full bg-[var(--brand)] px-4 text-[13px] font-semibold text-[#f7f7ff] disabled:cursor-not-allowed disabled:opacity-50";
const secondaryBtn =
  "inline-flex min-h-9 items-center justify-center rounded-full border border-[var(--border-hover)] bg-[var(--bg-surface)] px-4 text-[13px] font-semibold text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50";

/** One button plus a panel that covers publish, progress, result and take-down. */
export function PublishMenu({ blockedReason, state, onPublish, onCancel, onUnpublish, unpublishing, progressText, progressLines }: PublishMenuProps) {
  const localPanel = useState(false);
  const [open, setOpen] = useContext(PublishPanelContext) ?? localPanel;
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLPreElement>(null);
  const busyLabel = BUSY_LABEL[state.phase];
  const safeLines = progressLines.filter(line => publicLog.test(line.trim()));
  const missingConfiguration = (state.phase === "error" || state.phase === "blocked") && isPublishUnconfigured(state.message);
  const url = state.phase === "published" ? state.url : undefined;

  const close = useCallback(() => {
    setOpen(false);
    setConfirming(false);
  }, [setOpen]);

  useEffect(() => {
    if (!open) return;
    // A pointer press may turn into a scroll or be cancelled. Only dismiss
    // on a completed outside click, before its target can be replaced.
    const onClick = (event: MouseEvent) => {
      const wrap = wrapRef.current;
      if (wrap && !event.composedPath().includes(wrap)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) close();
    };
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [open, progressLines.length]);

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
          className="publish-panel absolute top-[calc(100%+8px)] right-0 z-[60] grid max-h-[calc(100dvh-80px)] w-[min(360px,calc(100vw-24px))] grid-cols-1 overflow-y-auto gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-[18px] text-sm leading-[1.6] shadow-[var(--shadow-lg)]"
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
                {(progressText && publicMessage(progressText)) || "This usually takes 1 to 3 minutes. You can close this panel and keep browsing."}
              </p>
              {safeLines.length > 0 && (
                <details
                  open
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
                    {safeLines.join("\n")}
                  </pre>
                </details>
              )}
              <PublishActions onClose={close} onCancel={onCancel} />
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
                  {publicMessage(state.message)}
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

function PublishActions({ onClose, onCancel }: { onClose: () => void; onCancel: () => void }) {
  // Closing the panel or finishing the deploy unmounts this confirmation.
  const [confirm, setConfirm] = useState(false);
  if (confirm) {
    return (
      <div className="grid gap-2 border-t border-[var(--border-color)] pt-3">
        <strong>Cancel this publish?</strong>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className={secondaryBtn} onClick={() => setConfirm(false)}>
            Keep publishing
          </button>
          <button type="button" className="min-h-9 rounded-full px-2 text-[13px] font-semibold text-[#b42318] hover:bg-[#fff1f0]" onClick={onCancel}>
            Confirm cancel
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-3">
      <button type="button" className="min-h-9 px-1 text-xs text-[var(--text-secondary)] hover:underline" onClick={() => setConfirm(true)}>
        Cancel publish
      </button>
      <button type="button" className={secondaryBtn} onClick={onClose}>Close</button>
    </div>
  );
}
