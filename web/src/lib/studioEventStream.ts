import { apiFetch } from "@/lib/apiUrl";

export type AuthenticatedSseMessage = { data: string; lastEventId: string };
export type AuthenticatedEventStream = {
  onmessage: ((message: AuthenticatedSseMessage) => void) | null;
  onerror: ((error?: unknown) => void) | null;
  close: () => void;
};

/** Shared incremental decoder for live build streams and finite restore responses. */
async function readEventStream(response: Response, onMessage: (message: AuthenticatedSseMessage) => void, closed: () => boolean = () => false) {
  if (!response.body) throw new Error("Missing event stream body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const emitBlock = (block: string) => {
    if (closed()) return;
    const data: string[] = [];
    let lastEventId = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("id:")) lastEventId = line.slice(3).trim();
      if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length || lastEventId) onMessage({ data: data.join("\n"), lastEventId });
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1 && !closed()) {
        emitBlock(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
      }
      if (closed()) return;
      if (done) break;
    }
    if (buffer.trim()) emitBlock(buffer.trim());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Restore never reconnects/replays the POST. Missing completion remains a transport failure. */
export async function readStudioRestoreResponse(response: Response, onPhase: (phase: string) => void) {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
    return { ok: response.ok, data: await response.json() };
  }
  let result: { ok: boolean; data: Record<string, unknown> } | undefined;
  await readEventStream(
    response,
    ({ data }) => {
      if (data === "[DONE]" || result) return;
      const event = JSON.parse(data);
      if (!event || typeof event !== "object") return;
      if (event.type === "preview_phase" && typeof event.phase === "string") onPhase(event.phase);
      if ((event.type === "restore_result" || event.type === "restore_error") && event.data && typeof event.data === "object") {
        result = { ok: event.type === "restore_result", data: event.data };
      }
    },
    () => Boolean(result)
  );
  if (!result) throw new Error("Preview restore stream ended before completion");
  return result;
}

/** Bearer transport only. EOF without an explicit close uses bounded reconnect. */
export function openAuthenticatedEventStream(
  path: string,
  request: (path: string, init?: RequestInit) => Promise<Response> = apiFetch
): AuthenticatedEventStream {
  const controller = new AbortController();
  let closed = false;
  const stream: AuthenticatedEventStream = {
    onmessage: null,
    onerror: null,
    close: () => {
      closed = true;
      controller.abort();
    },
  };
  void (async () => {
    try {
      const res = await request(path, { headers: { accept: "text/event-stream" }, signal: controller.signal });
      if (!res.ok || !res.body) throw new Error(`SSE request failed (${res.status})`);
      await readEventStream(
        res,
        (message) => stream.onmessage?.(message),
        () => closed
      );
      if (!closed) stream.onerror?.(new Error("SSE connection ended before it was closed"));
    } catch (error) {
      if (!closed) stream.onerror?.(error);
    }
  })();
  return stream;
}

export function shouldVerifyPreviewAfterStreamEnd(status?: string | null): boolean {
  return status !== "failed" && status !== "cancelled";
}
