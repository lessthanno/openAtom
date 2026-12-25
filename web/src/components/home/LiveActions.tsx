"use client";

import { useEffect, useState } from "react";
import { Copy, Check } from "lucide-react";
import { apiFetch } from "@/lib/apiUrl";
import { Icon } from "./home-icons";

export function LiveActions({ id }: { id: string }) {
  const [url, setUrl] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");

  useEffect(() => {
    const controller = new AbortController();
    apiFetch(`/api/app/${encodeURIComponent(id)}/deploy-status`, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        const target = new URL(data.url);
        if (!/^https:\/\/[a-z0-9-]+\.fly\.dev\/$/.test(target.href)) throw new Error();
        if (!controller.signal.aborted) setUrl(target.href);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [id, attempt]);

  useEffect(() => {
    if (copy !== "copied") return;
    const timer = window.setTimeout(() => setCopy("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copy]);

  if (failed) return <button type="button" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>Retry live link</button>;
  if (!url) return <span role="status">Loading link…</span>;
  return <>
    <a href={url} target="_blank" rel="noopener noreferrer"><span>Open </span>live app <Icon name="ArrowUpRight" size={15} /></a>
    <button type="button" aria-label={copy === "copied" ? "Copied" : "Copy link"} title={copy === "copied" ? "Copied" : "Copy link"}
      onClick={async () => {
        try { await navigator.clipboard.writeText(url); setCopy("copied"); }
        catch { setCopy("manual"); }
      }}>{copy === "copied" ? <Check size={15} /> : <Copy size={15} />}</button>
    {copy === "manual" && <input aria-label="Live URL" value={url} readOnly autoFocus onFocus={e => e.currentTarget.select()} />}
  </>;
}
