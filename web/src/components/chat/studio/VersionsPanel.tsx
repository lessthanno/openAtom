"use client";
import "./version-drawer.css";
import { useEffect, useRef } from "react";
import { BrandMark } from "@/components/shared/BrandMark";
import { versionLabel } from "@/lib/version-timeline";
import { VersionActions, type VersionControls } from "./version-controls";

const docBtn =
  "inline-flex min-h-[34px] items-center rounded-lg border border-[var(--border-hover)] bg-[var(--bg-surface)] px-3 text-[13px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45";

export function VersionsPanel({ controls: c }: { controls: VersionControls }) {
  const ref = useRef<HTMLDialogElement>(null);
  const {
    resource: { failed, data, reload },
    versions,
    blocked,
  } = c;
  const selected = c.viewing ?? c.current;
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  useEffect(() => {
    ref.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected?.id]);
  return (
    <dialog
      className="oa-history"
      ref={ref}
      aria-labelledby="versions-title"
      onCancel={(e) => {
        e.preventDefault();
        c.setHistory(false);
      }}
      onClick={(e) => {
        if (e.target === ref.current && e.clientX > e.currentTarget.getBoundingClientRect().right) c.setHistory(false);
      }}
    >
      <header>
        <h2 id="versions-title" className="leading-[1.4]">History</h2>
        <button className="oa-dismiss" aria-label="Close history" onClick={() => c.setHistory(false)}>
          ×
        </button>
      </header>
      <div className="oa-history-tab">
        <strong>Versions</strong>
      </div>
      {failed && (
        <p role="alert">
          Could not load versions. <button type="button" className={docBtn} onClick={reload}>Retry</button>
        </p>
      )}
      {!data && !failed && <p role="status">Loading…</p>}
      {data && !versions.length && <p>Your first successful build will appear here.</p>}
      {blocked && <p>{blocked}</p>}
      <ol className="min-h-0 list-none">
        {versions.map((v) => (
          <li key={v.id} data-selected={selected?.id === v.id}>
            <button className="oa-v-choose" aria-label={"View " + versionLabel(v)} aria-pressed={selected?.id === v.id} onClick={() => c.select(v)}>
              <span className="oa-thumb" aria-hidden>
                <BrandMark size={32} />
                <span>View preview</span>
              </span>
              <span className="oa-revision">
                <strong>{v.summary || c.title}</strong>
                <small>Creator not recorded</small>
                <time className="tabular-nums" dateTime={v.createdAt}>
                  {new Date(v.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                </time>
                <small>
                  <b>{versionLabel(v)}</b>
                  {v.isCurrent ? " Latest" : ""}
                  {v.isLive ? " · Live" : ""}
                </small>
              </span>
            </button>
            <VersionActions v={v} controls={c} />
          </li>
        ))}
      </ol>
    </dialog>
  );
}
