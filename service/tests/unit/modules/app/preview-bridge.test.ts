import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { PREVIEW_WRITE_BRIDGE, PREVIEW_PROXY_SOURCE } from "@/modules/app/preview-proxy-source";

function injectedPage(entry: string, destination = "iframe"): string {
  const transform = PREVIEW_PROXY_SOURCE.slice(PREVIEW_PROXY_SOURCE.indexOf("const bridge = "), PREVIEW_PROXY_SOURCE.indexOf("const headers = { ...upstreamResponse.headers"));
  return runInNewContext(transform + "\nbody", {
    html: `<head></head><body><script type="module" src="${entry}"></script></body>`,
    upstreamPort: 3001, vitePort: 3001, upstreamResponse: { statusCode: 200 },
    request: { headers: { "sec-fetch-dest": destination } },
  });
}

it.each(["main.tsx", "main.ts", "main.js"])("resolves preview identity before importing %s in an iframe", (file) => {
  const entry = "/src/" + file;
  const page = injectedPage(entry + "?t=123");
  expect(page).toContain("await restoreIdentity()");
  expect(page).toContain("event.origin !== editor");
  expect(page).toContain("event.data.nonce !== nonce");
  expect(page).not.toContain('src="/src/');
  expect(page.match(/await import\(.*\);/g)).toEqual([`await import("${entry}");`]);
  expect(page.indexOf("await restoreIdentity()")).toBeLessThan(page.indexOf("await import("));
  expect(injectedPage(entry, "document")).not.toContain("await restoreIdentity()");
});

it.each(["/src/main.jsx", "/src/main.ts?raw", "/src/other.ts", "https://example.org/src/main.ts", "/src/main.ts/extra"])(
  "does not turn unrelated entries into a dynamic import: %s", (entry) => {
    const page = injectedPage(entry);
    expect(page).toContain(`src="${entry}"`);
    expect(page).not.toContain("await restoreIdentity()");
  }
);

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

it("bounds retries to refused, bodyless preview API reads and stops when the client leaves", () => {
  const source = PREVIEW_PROXY_SOURCE.slice(PREVIEW_PROXY_SOURCE.indexOf("function upstreamPortFor"), PREVIEW_PROXY_SOURCE.indexOf('server.on("upgrade"'));
  const run = (method: string, url = "/api/items", code = "ECONNREFUSED", headers = {}) => {
    const timers: (() => void)[] = [];
    const upstream = { on: vi.fn(), end: vi.fn() };
    const response = { writeHead: vi.fn(), end: vi.fn(), destroyed: false };
    const http = { createServer: (f: unknown) => f, request: vi.fn(() => upstream) };
    const serve = runInNewContext(source + "\nserver", {
      http, apiPort: 3002, vitePort: 3001, setTimeout: (fn: () => void) => timers.push(fn),
    });
    serve({ method, url, headers, pipe: vi.fn() }, response);
    const fail = () => upstream.on.mock.calls.at(-1)![1]({ code });
    fail();
    return { timers, response, http, fail };
  };
  for (const blocked of [run("POST"), run("GET", "/"), run("GET", "/api/items", "ECONNRESET"),
    run("GET", "/api/items", "ECONNREFUSED", { "content-length": "3" })]) {
    expect(blocked.timers).toHaveLength(0);
    expect(blocked.response.writeHead).toHaveBeenCalledWith(503, expect.anything());
  }
  const read = run("GET");
  for (let i = 0; i < 6; i++) {
    expect(read.response.end).not.toHaveBeenCalled();
    read.timers.shift()!();
    read.fail();
  }
  expect(read.timers).toHaveLength(0);
  expect(read.response.writeHead).toHaveBeenCalledWith(503, expect.anything());
  const closed = run("HEAD");
  closed.response.destroyed = true;
  closed.timers.shift()!();
  expect(closed.http.request).toHaveBeenCalledOnce();
});
