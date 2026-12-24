import { describe, expect, it, vi } from "vitest";
import {
  openAuthenticatedEventStream,
  readStudioRestoreResponse,
  shouldVerifyPreviewAfterStreamEnd,
  type AuthenticatedSseMessage,
} from "@/lib/studioEventStream";

function response(text: string, splitBytes = false) {
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream({
      start(controller) {
        if (splitBytes) for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        else controller.enqueue(bytes);
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } }
  );
}

describe("Studio HTTP event stream", () => {
  it("streams restore stages before completion across arbitrary network chunks", async () => {
    const phases = vi.fn();
    const result = await readStudioRestoreResponse(
      response(
        'data: {"type":"preview_phase","phase":"creating-sandbox"}\r\n\r\n' +
          'data: {"type":"preview_phase","phase":"restoring-source"}\r\n\r\n' +
          'data: {"type":"restore_result","data":{"sessionId":"runtime","previewUrl":"https://preview.test"}}\r\n\r\n' +
          'data: {"type":"preview_phase","phase":"stale"}\r\n\r\n',
        true
      ),
      phases
    );
    expect(phases.mock.calls).toEqual([["creating-sandbox"], ["restoring-source"]]);
    expect(result).toEqual({ ok: true, data: { sessionId: "runtime", previewUrl: "https://preview.test" } });
  });
  it("keeps a restore failure as a failure even on a successful HTTP stream", async () => {
    const result = await readStudioRestoreResponse(
      response('data: {"type":"restore_error","status":409,"data":{"code":"PREVIEW_RESTORE_IN_PROGRESS"}}\n\n'),
      vi.fn()
    );
    expect(result).toEqual({ ok: false, data: { code: "PREVIEW_RESTORE_IN_PROGRESS" } });
  });
  it.each([200, 409])("accepts legacy JSON responses (%s)", async (status) => {
    const data = { code: "legacy-result" };
    expect(await readStudioRestoreResponse(Response.json(data, { status }), vi.fn())).toEqual({ ok: status === 200, data });
  });
  it("rejects EOF without a restore result instead of leaving a permanent spinner", async () => {
    await expect(readStudioRestoreResponse(response('data: {"type":"preview_phase","phase":"starting-preview"}\n\ndata: [DONE]\n\n'), vi.fn())).rejects.toThrow(
      "before completion"
    );
  });
  it.each([false, true])("parses fragmented UTF-8 and CRLF SSE (splitBytes=%s)", async (splitBytes) => {
    const messages: AuthenticatedSseMessage[] = [];
    const ended = Promise.withResolvers<void>();
    const stream = openAuthenticatedEventStream("/api/app/test/stream", async () =>
      response("id: 3\r\ndata: 中文\r\ndata: second line\r\n\r\nid: 4\r\ndata: done\r\n\r\n", splitBytes)
    );
    stream.onmessage = (message) => messages.push(message);
    stream.onerror = () => ended.resolve();
    await ended.promise;
    expect(messages).toEqual([
      { data: "中文\nsecond line", lastEventId: "3" },
      { data: "done", lastEventId: "4" },
    ]);
    stream.close();
  });

  it("reports unexpected clean EOF so a live turn does not get stuck forever", async () => {
    const ended = Promise.withResolvers<unknown>();
    const stream = openAuthenticatedEventStream("/api/app/test/stream", async () => response(": heartbeat\n\n"));
    stream.onerror = ended.resolve;
    expect(await ended.promise).toBeInstanceOf(Error);
    stream.close();
  });

  it("does not deliver buffered events after the consumer closes at DONE", async () => {
    const done = Promise.withResolvers<void>();
    const errors = vi.fn();
    const messages: string[] = [];
    const stream = openAuthenticatedEventStream("/api/app/test/stream", async () => response("data: [DONE]\n\ndata: stale\n\n"));
    stream.onerror = errors;
    stream.onmessage = (message) => {
      messages.push(message.data);
      stream.close();
      done.resolve();
    };
    await done.promise;
    expect(messages).toEqual(["[DONE]"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("routes HTTP failures to the existing reconnect coordinator", async () => {
    const failed = Promise.withResolvers<unknown>();
    const stream = openAuthenticatedEventStream("/api/app/test/stream", async () => new Response(null, { status: 503 }));
    stream.onerror = failed.resolve;
    expect(String(await failed.promise)).toContain("503");
    stream.close();
  });

  it("never starts preview verification from a failed or cancelled transport end", () => {
    expect(shouldVerifyPreviewAfterStreamEnd("failed")).toBe(false);
    expect(shouldVerifyPreviewAfterStreamEnd("cancelled")).toBe(false);
    expect(shouldVerifyPreviewAfterStreamEnd("completed")).toBe(true);
    expect(shouldVerifyPreviewAfterStreamEnd(null)).toBe(true);
  });
});
