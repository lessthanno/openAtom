"use client";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/apiUrl";
import { versionLabel, type AppVersion } from "@/lib/version-timeline";
import { type VersionControls } from "./version-controls";
export function VersionPreview({ controls, version, mobile }: { controls: VersionControls; version: AppVersion; mobile: boolean }) {
  const [url, setUrl] = useState(""),
    [attempt, retry] = useState(0),
    [failed, setFailed] = useState(false);
  const { sid, previewCache } = controls;
  useEffect(() => {
    const key = sid + ":" + version.id;
    const cached = previewCache.current.get(key);
    if (!attempt && cached && cached.expires > Date.now()) {
      setUrl(cached.url);
      return;
    }
    const started = Date.now();
    const ac = new AbortController();
    const timeout = window.setTimeout(() => {
      ac.abort();
      setFailed(true);
    }, 125000);
    setFailed(false);
    setUrl("");
    async function run() {
      try {
        const r = await apiFetch(`/api/app/${encodeURIComponent(sid)}/versions/${encodeURIComponent(version.id)}/preview`, {
          method: "POST",
          signal: ac.signal,
        });
        if (!r.ok) throw new Error();
        const src = new URL((await r.json()).previewUrl);
        if (
          src.origin === location.origin ||
          src.username ||
          src.password ||
          !(src.protocol === "https:" || (src.protocol === "http:" && ["127.0.0.1", "localhost"].includes(src.hostname)))
        )
          throw new Error();
        if (!ac.signal.aborted) {
          previewCache.current.set(key, { url: src.href, expires: started + 390000 });
          setUrl(src.href);
        }
      } catch {
        if (!ac.signal.aborted) setFailed(true);
      } finally {
        clearTimeout(timeout);
      }
    }
    void run();
    return () => {
      ac.abort();
      clearTimeout(timeout);
    };
  }, [sid, version.id, attempt, previewCache]);
  return (
    <section className="oa-archive">
      {failed ? (
        <div role="alert">
          Could not open this version. <button onClick={() => retry((a) => a + 1)}>Retry</button>
        </div>
      ) : !url ? (
        <p role="status">Opening {versionLabel(version)}…</p>
      ) : (
        <iframe
          key={url}
          title={`Preview ${versionLabel(version)}`}
          src={url}
          sandbox="allow-scripts allow-same-origin allow-forms"
          referrerPolicy="no-referrer"
          style={{ maxWidth: mobile ? 390 : "100%" }}
        />
      )}
    </section>
  );
}
