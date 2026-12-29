import { useEffect, useState, type RefObject } from "react";
import { respondToPreviewIdentity } from "./preview-identity";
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

    async function checkpoint(): Promise<boolean> {
      // Retry only the checkpoint against its original binding. Never repeat the app mutation.
      const deadline = performance.now() + 32000;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          if (disposed) return false;
          const delay = 500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
          if (performance.now() + delay + 1000 >= deadline) return false;
          await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
          if (disposed) return false;
        }
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) return false;
        try {
          const response = await apiFetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
            signal: AbortSignal.timeout(remaining),
          });
          const result = await response.json().catch(() => null);
          if (response.ok) return response.status === 200 && result?.saved === true;
          const error = result?.error ?? result;
          const busy = response.status === 409 && (error?.code === "PREVIEW_SYNC_BUSY" ||
            error?.message === "Preview sync busy.");
          if (!busy && ![502, 503, 504].includes(response.status)) return false;
        } catch {
          // Transport failure. The same snapshot endpoint can safely capture the latest state.
        }
      }
      return false;
    }

    // A write during a dump needs a subsequent dump. Merge bursts, never race them.
    async function save() {
      running = true;
      while (pending.size) {
        const delay = nextStart - Date.now();
        if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay));
        const batch = pending;
        pending = new Map();
        nextStart = Date.now() + 1000;
        const ok = await checkpoint();
        if (!disposed) {
          setFailed(!ok);
          for (const [requestId, frame] of batch) {
            if (frame === previewIframeRef.current?.contentWindow) {
              // Legacy bridges wait for completion, not backup status. Preserve the original PUT response.
              frame.postMessage({ type: "oa:preview-ack", requestId, saved: ok }, origin);
            }
          }
        }
      }
      running = false;
    }

    function receive(event: MessageEvent) {
      const frame = previewIframeRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== origin) return;
      if (event.data?.type === "oa:identity-request") {
        if (sid) respondToPreviewIdentity(event, frame, origin, sid);
        return;
      }
      const { type, requestId } = event.data ?? {};
      if (type !== "oa:preview-write" || typeof requestId !== "string" || !idPattern.test(requestId)) return;
      if (pending.size >= 64) {
        frame.postMessage({ type: "oa:preview-ack", requestId, saved: false }, origin);
        setFailed(true);
        return;
      }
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
