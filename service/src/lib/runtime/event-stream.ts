import { Logger } from "@nestjs/common";
import { Readable } from "node:stream";

export const log = new Logger("AppRuntime");

export type SseSend = (data: Record<string, unknown>) => void;

export interface ClaudeEventForwardState {
  toolNameById: Map<string, string>;
}

/**
 * Return a Node Readable that the controller pipes into a FastifyReply
 * after setting `Content-Type: text/event-stream`. Replaces the web
 * `sseResponse(Response)` helper since Nest+Fastify doesn't speak Web Streams.
 */

export function sseStream(producer: (send: SseSend) => Promise<void>): Readable {
  const stream = new Readable({ read() {} });
  const send: SseSend = (data) => {
    stream.push(`data: ${JSON.stringify(data)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    try {
      stream.push(`: keepalive ${Date.now()}\n\n`);
    } catch {
      /* stream already closed */
    }
  }, 10_000);
  (async () => {
    try {
      await producer(send);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      log.error(`[sseStream] producer failed: ${msg}`, err instanceof Error ? err.stack : undefined);
      send({ error: msg });
    } finally {
      clearInterval(heartbeat);
      stream.push("data: [DONE]\n\n");
      stream.push(null);
    }
  })();
  return stream;
}

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
  Connection: "keep-alive",
} as const;
