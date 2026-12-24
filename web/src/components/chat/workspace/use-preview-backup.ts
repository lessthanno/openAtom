import { useEffect, useState, type RefObject } from "react";
import { apiFetch } from "@/lib/apiUrl";

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

type Preview = {
  sid: string | null;
  runtimeSid: string | null;
  iframeUrl: string;
  previewIframeRef: RefObject<HTMLIFrameElement | null>;
};

export function usePreviewBackup({ sid, runtimeSid, iframeUrl, previewIframeRef }: Preview) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!sid || !runtimeSid || !/^https?:\/\//i.test(iframeUrl)) return;
    let origin: string;
    try { origin = new URL(iframeUrl).origin; } catch { return; }
    if (!origin || origin === window.location.origin) return;
    const endpoint = `/api/app/${encodeURIComponent(sid)}/preview-data`;
    const body = JSON.stringify({ runtimeSessionId: runtimeSid, previewUrl: origin });
    let disposed = false;
    let running = false;
    let nextStart = 0;
    let pending = new Map<string, Window>();

    // A write during a dump needs a subsequent dump. Merge bursts, never race them.
    async function save() {
      running = true;
      while (pending.size) {
        const delay = nextStart - Date.now();
        if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay));
        const batch = pending;
        pending = new Map();
        nextStart = Date.now() + 1000;
        let ok = false;
        try {
          const response = await apiFetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
            signal: AbortSignal.timeout(33000),
          });
          ok = response.ok;
        } catch {
          // This warning concerns only the backup. The app's own write succeeded.
        }
        if (!disposed) {
          setFailed(!ok);
          for (const [requestId, frame] of batch) {
            if (frame === previewIframeRef.current?.contentWindow) {
              frame.postMessage({ type: "oa:preview-ack", requestId }, origin);
            }
          }
        }
      }
      running = false;
    }

    function receive(event: MessageEvent) {
      const frame = previewIframeRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== origin) return;
      const { type, requestId } = event.data ?? {};
      if (type !== "oa:preview-write" || typeof requestId !== "string" || !idPattern.test(requestId)) return;
      if (pending.size >= 64) return;
      pending.set(requestId, frame);
      if (!running) void save();
    }

    window.addEventListener("message", receive);
    return () => {
      // Let writes already accepted finish against their original runtime binding.
      disposed = true;
      window.removeEventListener("message", receive);
    };
  }, [sid, runtimeSid, iframeUrl, previewIframeRef]);

  return failed;
}
