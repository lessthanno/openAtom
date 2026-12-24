"use client";
import "./version-history.css";
import { useState, useEffect, useRef } from "react";
import { apiFetch } from "@/lib/apiUrl";

import { useAppResource } from "@/lib/useAppResource";
import { versionLabel, type AppVersion } from "@/lib/version-timeline";
import type { StudioController } from "../workspace/use-studio-controller";
import { isBusyPublishState } from "../workspace/publish-state";
type Intent = "restore" | "share";
const pathFor = (id: string, v: AppVersion) => `/api/app/${encodeURIComponent(id)}/versions/${encodeURIComponent(v.id)}`;
export function useVersionControls(studio: StudioController) {
  const { sid, loading, isRestoring, publishState, setActiveTab, setH5Sheet, setChatOpen, onVersionAvailable } = studio;
  const resource = useAppResource<{ versions: AppVersion[] }>(
    sid ? `/api/app/${encodeURIComponent(sid)}/versions` : null,
    `${loading}:${isRestoring}:${studio.builtAgent?.id}:${publishState}`
  );
  const { viewedVersionId: view, setViewedVersionId: setView } = studio;
  const [history, setHistory] = useState(false);
  const [archivePath, setArchivePath] = useState<string | null>(null);
  const restoring = useRef(false);
  const selectedCard = useRef<string | null>(null);
  const previewCache = useRef(new Map<string, { url: string; expires: number }>());
  useEffect(() => {
    if (studio.activeTab === "versions") {
      setHistory(true);
      setActiveTab("preview");
    }
  }, [studio.activeTab, setActiveTab]);
  useEffect(() => {
    if (!selectedCard.current || studio.activeTab !== "preview" || !studio.chatOpen) return;
    const target = selectedCard.current;
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById("card-" + target);
      if (el) {
        el.scrollIntoView({ block: "center" });
        selectedCard.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [view, history, studio.activeTab, studio.chatOpen]);
  const [dialog, setDialog] = useState<{ version: AppVersion; intent: Intent } | null>(null);
  const versions = resource.data?.versions ?? [];
  const current = versions.find((v) => v.isCurrent);
  const viewing = versions.find((v) => v.id === view && !v.isCurrent);
  const blocked =
    loading || studio.postInFlight
      ? "Generation is running."
      : isRestoring
        ? "Restoring preview."
        : isBusyPublishState(publishState)
          ? "Publish is running."
          : null;
  useEffect(() => {
    if (current?.id) onVersionAvailable();
  }, [current?.id, onVersionAvailable]);
  useEffect(() => {
    if (loading || isRestoring) setView(null);
  }, [loading, isRestoring]);
  const select = (version?: AppVersion) => {
    setHistory(false);
    setDialog(null);
    setArchivePath(null);
    studio.setFileSheetOpen(false);
    selectedCard.current = version?.id ?? current?.id ?? null;
    setView(version && !version.isCurrent ? version.id : null);
    setH5Sheet(null);
    setActiveTab("preview");
    setChatOpen(!window.matchMedia("(max-width: 640px)").matches);
  };
  const ask = (version: AppVersion, intent: Intent) => setDialog({ version, intent });
  const restore = async (version: AppVersion) => {
    if (restoring.current || blocked || version.isCurrent || current?.id === version.id) return;
    setDialog(null);
    select();
    restoring.current = true;
    try {
      await studio.reopenSandbox(version.id);
    } finally {
      restoring.current = false;
      resource.reload();
    }
  };
  return {
    history,
    setHistory,
    archivePath,
    setArchivePath,
    previewCache,
    sid: sid ?? "",
    title: studio.builtAgent?.name || studio.appName,
    versions,
    viewing,
    current,
    blocked,
    dialog,
    ask,
    restore,
    select,
    close: () => setDialog(null),
    resource,
  };
}
export type VersionControls = ReturnType<typeof useVersionControls>;
export function VersionActions({ v, controls, restore = true }: { v: AppVersion; controls: VersionControls; restore?: boolean }) {
  return (
    <div className="oa-v-actions">
      <button aria-label={"Share " + versionLabel(v)} onClick={() => controls.ask(v, "share")}>
        Share
      </button>
      {restore && !v.isCurrent && (
        <button
          disabled={!!controls.blocked}
          title={controls.blocked ?? "Restore as a new version"}
          aria-label={"Restore " + versionLabel(v)}
          onClick={() => controls.ask(v, "restore")}
        >
          Restore
        </button>
      )}
    </div>
  );
}
export function VersionCard({ version: v, controls: c }: { version: AppVersion; controls: VersionControls }) {
  const selected = (c.viewing ?? c.current)?.id === v.id;
  return (
    <article
      id={"card-" + v.id}
      className="oa-v-card mt-4 mb-2 ml-11 min-w-0 max-w-[380px] rounded-xl border border-[#e4e4df] bg-[#fafaf9] pb-[5px] data-[selected=true]:border-[#5266ff] data-[selected=true]:bg-[#e5e8f9] @max-[390px]:ml-1 [.x-assistant-row_&]:ml-0 [&>.oa-v-actions]:px-1.5"
      data-selected={selected}
    >
      <button
        type="button"
        className="oa-result flex w-full items-start gap-3 rounded-xl border-0 bg-transparent pt-3 pr-[15px] pb-[5px] pl-[17px] text-left leading-[22px] text-[#1c1c1d] hover:bg-[#00000006] @max-[390px]:gap-2"
        aria-label={`View ${versionLabel(v)}`}
        aria-pressed={selected}
        onClick={() => c.select(v)}
      >
        <span className="oa-result-copy flex min-w-0 flex-1 flex-col gap-[5px] text-sm">
          <strong className="truncate font-semibold">
            {versionLabel(v)}
            {v.isCurrent ? " · Latest" : ""}
            {v.isLive ? " · Live" : ""}
          </strong>
          <span className="truncate text-[#424346]">{v.summary || c.title}</span>
        </span>
        <svg className="mt-[3px] shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 7H5c7 0 7 10 14 10h2.5m-3-2.8 3 2.8-3 2.8M2.5 17H5c2 0 3.6-1 5-2.7M14 9.7C15.5 7.8 17 7 19 7h2.5m-3-2.8 3 2.8-3 2.8" />
        </svg>
      </button>
      <VersionActions v={v} controls={c} />
    </article>
  );
}
export function VersionDialog({ controls: c }: { controls: VersionControls }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [link, setLink] = useState(""),
    [copied, setCopied] = useState(false);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  if (!c.dialog) return null;
  const { intent, version: v } = c.dialog;
  const label = versionLabel(v);
  const restore = intent === "restore";
  const refusal = restore ? c.blocked || (c.current?.id === v.id ? "Already current." : "") : "";
  const proceed = async () => {
    if (busy || refusal) return;
    setBusy(true);
    setError("");
    try {
      if (restore) {
        await c.restore(v);
        return;
      }
      const response = await apiFetch(pathFor(c.sid, v) + "/" + intent, { method: "POST" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (typeof data.token === "string" && /^[a-f0-9]{64}$/.test(data.token)) setLink(window.location.origin + "/share/" + data.token);
      else throw new Error();
    } catch {
      setError("Could not " + intent + " this version. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className="oa-version-dialog"
      aria-labelledby="version-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) c.close();
      }}
    >
      <button aria-label="Close" className="oa-dismiss" disabled={busy} onClick={c.close}>
        ×
      </button>
      <h2 id="version-dialog-title">{restore ? "Restore " + label + "?" : "Share " + label}</h2>
      <p>
        {restore
          ? "Restore the code from " +
            new Date(v.createdAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "medium" }) +
            " as a new version. Later changes stay in history and can be restored again."
          : "Anyone with this link can preview this version. Later edits won’t change it."}
      </p>
      {link && <input readOnly aria-label="Share link" value={link} onFocus={(e) => e.target.select()} />}
      {(refusal || error) && <p role="alert">{refusal || error}</p>}
      <footer>
        {restore && v.id !== c.viewing?.id && (
          <button className="oa-preview-first" disabled={busy} onClick={() => c.select(v)}>
            Preview version
          </button>
        )}
        <button disabled={busy} onClick={c.close}>
          {link ? "Done" : "Cancel"}
        </button>
        {link ? (
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              } catch {
                setError("Select and copy the link above.");
              }
            }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        ) : (
          <button disabled={busy || !!refusal} onClick={proceed}>
            {busy ? "Working…" : restore ? "Confirm restore" : "Create link"}
          </button>
        )}
      </footer>
    </dialog>
  );
}
