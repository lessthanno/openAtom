import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { PREVIEW_WRITE_BRIDGE, PREVIEW_PROXY_SOURCE } from "@/modules/app/preview-proxy-source";

function preview(top = false) {
  const parent = { postMessage: vi.fn() };
  const send = vi.fn(async () => ({ ok: true }));
  const origin = "https://preview.example";
  const events = new EventTarget();
  const win = Object.assign(events, { parent: top ? events : parent, fetch: send as (...args: unknown[]) => Promise<{ok: boolean}> });
  class Xhr extends EventTarget {
    status = 200;
    open(_method: string, _path: string) {}
    send() { this.dispatchEvent(new Event("loadend")); }
  }
  runInNewContext(PREVIEW_WRITE_BRIDGE, {
    window: win, crypto, document: { baseURI: origin }, location: { origin }, URL, XMLHttpRequest: Xhr,
    setTimeout, clearTimeout,
  });
  function ack(id: string) {
    events.dispatchEvent(Object.assign(new Event("message"), { source: parent, data: { type: "oa:preview-ack", requestId: id } }));
  }
  return { win, parent, send, ack, Xhr };
}

it("waits for the matching acknowledgement without exposing app data", async () => {
  const { win, parent, ack } = preview();
  const completed = vi.fn();
  const result = win.fetch("/api/items?private", { method: "POST", body: "sensitive" }).then(completed);
  await vi.waitFor(() => expect(parent.postMessage).toHaveBeenCalledOnce());
  const id = parent.postMessage.mock.calls[0][0].requestId;
  expect(parent.postMessage).toHaveBeenCalledWith({ type: "oa:preview-write", requestId: id }, "*");
  ack("other");
  await Promise.resolve();
  expect(completed).not.toHaveBeenCalled();
  ack(id);
  await result;
  expect(completed).toHaveBeenCalledWith({ok: true});
  expect(PREVIEW_PROXY_SOURCE).toContain(JSON.stringify("<script>" + PREVIEW_WRITE_BRIDGE + "</script>"));
});

it("ignores reads, foreign calls, failures and standalone windows", async () => {
  const { win, parent, send } = preview();
  await win.fetch("/api/items");
  await win.fetch("https://other.example/api/items", { method: "POST" });
  await win.fetch("/apiary", { method: "POST" });
  send.mockResolvedValueOnce({ok: false});
  await win.fetch("/api/items", { method: "PATCH" });
  expect(parent.postMessage).not.toHaveBeenCalled();
  const standalone = preview(true);
  await standalone.win.fetch("/api/items", { method: "POST" });
  expect(standalone.parent.postMessage).not.toHaveBeenCalled();
});

it("backs up a successful XHR write once, even if the XHR object is reused for reads", () => {
  const { Xhr, parent, ack } = preview();
  const req = new Xhr();
  req.open("DELETE", "/api/item");
  req.send();
  ack(parent.postMessage.mock.calls[0][0].requestId);
  req.open("GET", "/api/items");
  req.send();
  expect(parent.postMessage).toHaveBeenCalledOnce();
});

it("does not strand a successful app response when the editor is gone", async () => {
  vi.useFakeTimers();
  try {
    const {win} = preview();
    const request = win.fetch("/api/items", {method: "POST"});
    await vi.advanceTimersByTimeAsync(35001);
    expect(await request).toEqual({ok:true});
  } finally {
    vi.useRealTimers();
  }
});
