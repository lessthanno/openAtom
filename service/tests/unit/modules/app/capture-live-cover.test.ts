import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { captureLiveCover } from "@/modules/app/capture-live-cover";
import { PROJECT_COVER_SOURCE } from "@/modules/app/project-cover-source";

const origin = "https://3000-active.e2b.app";
const jpeg = Buffer.from([
  255, 216, 255, 192, 0, 17, 8, 0, 240, 1, 128, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1,
  255, 218, 0, 12, 3, 1, 0, 2, 17, 3, 17, 0, 63, 0, 127, 255, 217,
]).toString("base64");
function active(run: ReturnType<typeof vi.fn>) {
  return { commands: { run }, getHost: () => "3000-active.e2b.app" } as never;
}

// Execute the exact embedded command against an in-memory page and canvas.
// No subprocess, network, browser or E2B client is involved.
async function simulate(text: string, status = 200, blank = false, endpoint?: string) {
  const pixels = new Uint8Array(96 * 60 * 4);
  if (!blank) pixels.fill(255, 0, pixels.length / 2);
  const body = {
    innerText: text, querySelector: () => null, querySelectorAll: () => [], matches: () => false,
    getBoundingClientRect: () => ({ width: 800, height: 400, top: 0, left: 0, right: 800, bottom: 400 }),
  };
  const document = {
    body, querySelector: () => null,
    createElement: () => ({
      getContext: () => ({ drawImage() {}, getImageData: () => ({ data: pixels }) }),
      toDataURL: () => "data:image/jpeg;base64," + jpeg,
    }),
  };
  const screenshot = vi.fn(async (_options: { style: string }) => Buffer.from("masked"));
  const getByText = vi.fn((pattern: RegExp) => pattern);
  const close = vi.fn();
  const replies: unknown[] = [];
  const fetch = vi.fn();
  const goto = vi.fn(async () => {
    if (endpoint) {
      const intercept = route.mock.calls.at(-1)?.[1];
      await intercept({
        request: () => ({ url: () => "http://127.0.0.1:3000" + endpoint, method: () => "GET", resourceType: () => "fetch" }),
        fetch, fulfill: ({ body }: { body: string }) => replies.push(JSON.parse(body)),
      });
      if (Array.isArray(replies.at(-1))) onError?.();
    }
    return { status: () => status };
  });
  let onError: (() => void) | undefined;
  const evaluate = (fn: (arg: unknown) => unknown, arg?: unknown) => fn(arg);
  const page = {
    on(name: string, handler: () => void) { if (name === "pageerror") onError = handler; },
    url: () => "http://127.0.0.1:3000/", context: () => context, goto, screenshot, getByText,
    evaluate, async waitForLoadState() {}, waitForFunction(fn: () => boolean) { if (!fn()) throw new Error("not ready"); },
  };
  const route = vi.fn();
  const context = {
    route, routeWebSocket: vi.fn(), close: vi.fn(), newPage: vi.fn(),
  };
  const browser = { newContext: vi.fn(() => {
    context.newPage.mockReset().mockResolvedValueOnce(page).mockResolvedValue({ evaluate, close: vi.fn() });
    return context;
  }), close };
  const run = vi.fn(async (command: string) => {
    const lines = command.split("\n");
    expect(lines.shift()).toContain("node --input-type=commonjs - - - all --project-cover");
    expect(lines.pop()).toBe("ATOMS_LIVE_COVER");
    let stdout = "";
    await runInNewContext(lines.join("\n"), {
      require: (id: string) => id === "node:child_process" ? { execFileSync: () => "/global" } : { chromium: { launch: () => browser } },
      process: { argv: ["node", "-", "-", "-", "all", "--project-cover"], env: {}, stdout: { write: (s: string) => { stdout += s; } } },
      URL, document, innerHeight: 800, innerWidth: 1280, getComputedStyle: () => ({ opacity: "1" }),
      Image: class { decode() {} },
    });
    return { stdout, exitCode: 0 };
  });
  const report = vi.fn();
  const image = await captureLiveCover(active(run), origin, report);
  expect(close).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledOnce();
  expect(goto).toHaveBeenCalledWith("http://127.0.0.1:3000", expect.anything());
  expect(context.routeWebSocket).toHaveBeenCalledTimes(browser.newContext.mock.calls.length);
  expect(context.close).toHaveBeenCalledTimes(browser.newContext.mock.calls.length);
  expect(fetch).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledOnce();
  return { image, screenshot, getByText, replies, stage: report.mock.calls[0][0], intercept: route.mock.calls[0][1] };
}

describe("live preview covers", () => {
  it("defers gates without an empty probe instead of caching a fully masked cover", async () => {
    const screenshot = vi.fn();
    await runInNewContext(PROJECT_COVER_SOURCE + "\ncaptureProjectCover(page, null)", {
      process: { argv: ["node", "-", "-", "-", "all", "--project-cover"] }, gateMode: "all", URL,
      previewUrl: origin, page: { url: () => origin, screenshot },
    });
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("retains static text and illustrations while masking private areas and sensitive text", async () => {
    const { image, screenshot, getByText } = await simulate("Calendar dashboard");
    expect(image).toBe(jpeg);
    const [sensitive] = getByText.mock.calls[0];
    expect(screenshot).toHaveBeenCalledWith(expect.objectContaining({ mask: [sensitive] }));
    const [{ style }] = screenshot.mock.calls[0];
    expect(style).not.toMatch(/text-fill-color:transparent|background-image:none|img,svg,picture/);
    for (const selector of ["form,[role=form]", "input", "textarea", "tbody", "data-private", "username", "avatar", "record", "identity", "data-user-id"]) {
      expect(style).toContain(selector);
    }
    for (const value of ["someone@example.org", "13812345678", "@someone", "API key", "Welcome back, June"]) {
      expect(sensitive.test(value)).toBe(true);
    }
    for (const value of ["Calendar dashboard", "Plan your next trip", "Get started"]) expect(sensitive.test(value)).toBe(false);
  });

  it.each([
    ["", 200], ["Loading…", 200], ["Preview is starting", 200], ["Internal Server Error", 200], ["Dashboard", 503],
    ["Calendar\nFailed to load records", 200], ["Calendar\nTypeError: undefined is not a function", 200],
  ] as const)("skips unusable page %s (%i)", async (text, status) => {
    const { image, screenshot } = await simulate(text, status);
    expect(image).toBeNull();
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("uses a fresh context inside one browser after a synthetic list causes a page error", async () => {
    const { replies, stage, image, screenshot } = await simulate("Calendar dashboard", 200, false, "/api/events?limit=10");
    expect(replies).toEqual([[], expect.objectContaining({ events: [], items: [], data: [], rows: [], records: [] })]);
    expect(stage).toBe("captured");
    expect(image).toBe(jpeg);
    expect(screenshot).toHaveBeenCalledOnce();
  });

  it("never retries more than once and rejects error screens after the second synthetic response", async () => {
    const { replies, stage, image, screenshot } = await simulate("Dashboard\nUnable to load entries", 200, false, "/api/events");
    expect(replies).toHaveLength(2);
    expect(stage).toBe("not-ready");
    expect(image).toBeNull();
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("discards images that became blank after masking", async () => {
    const { image, screenshot } = await simulate("Calendar dashboard", 200, true);
    expect(screenshot).toHaveBeenCalledOnce();
    expect(image).toBeNull();
  });

  it("allows only read-only local requests with no redirect following", async () => {
    const { intercept } = await simulate("Calendar dashboard");
    const local = "http://127.0.0.1:3000";
    for (const [url, method, status] of [[origin, "GET", 200], [local, "POST", 200], [local, "GET", 302], [local, "GET", 200]] as const) {
      const fetch = vi.fn(async () => ({ status: () => status, headers: () => ({ "content-type": "text/html" }), text: () => '<div id="root"></div>' }));
      const abort = vi.fn(async () => {});
      const fulfill = vi.fn();
      await intercept({ request: () => ({ url: () => url, method: () => method, resourceType: () => "document" }), fetch, abort, fulfill });
      const allowed = url === local && method === "GET";
      if (allowed) expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ maxRedirects: 0 }));
      else expect(fetch).not.toHaveBeenCalled();
      expect(allowed && status === 200 ? fulfill : abort).toHaveBeenCalledOnce();
    }
  });

  it("rejects SSR and embedded private state before the browser receives the document", async () => {
    const { intercept } = await simulate("Calendar dashboard");
    for (const html of [
      '<script id="__NEXT_DATA__">{"props":{"pageProps":{"name":"test"}}}</script>',
      '<script>self.__next_f.push([1,"records"])</script>',
      '<script>window.__INITIAL_STATE__ = {}</script>',
      '<div id="root"><p>Saved record</p></div>',
    ]) {
      const fetch = vi.fn(async () => ({ status: () => 200, headers: () => ({ "content-type": "text/html" }), text: () => html }));
      const abort = vi.fn(async () => {});
      const fulfill = vi.fn();
      await intercept({ request: () => ({ url: () => "http://127.0.0.1:3000/", method: () => "GET", resourceType: () => "document" }), fetch, abort, fulfill });
      expect(abort).toHaveBeenCalledOnce();
      expect(fulfill).not.toHaveBeenCalled();
    }
  });

  it("never reaches a live API, identity endpoint or uploaded image, including via a Next image proxy", async () => {
    const { intercept } = await simulate("Calendar dashboard");
    const local = "http://127.0.0.1:3000";
    for (const [path, type, expected] of [
      ["/api/records", "fetch", "[]"], ["/notes", "xhr", "[]"], ["/api/me", "fetch", "null"],
      ["/api/records.js", "script", "abort"], ["/uploads/user.jpg", "image", "abort"],
      ["/_next/image?url=%2Fapi%2Fprivate.jpg", "image", "abort"], ["/_next/image?url=https://example.org/a.jpg", "image", "abort"],
      ["/api/avatars/1.svg", "image", "abort"], ["/settings", "document", "abort"], ["/feed", "eventsource", "abort"],
      ["/src/main.tsx", "script", "/src/main.tsx"], ["/@vite/client", "script", "/@vite/client"],
      ["/@vite/env", "script", "/@vite/env"], ["/@id/react/jsx-runtime", "script", "/@id/react/jsx-runtime"],
      ["/@fs/home/user/app/node_modules/vite/dist/client/env.mjs", "script", "/@fs/home/user/app/node_modules/vite/dist/client/env.mjs"],
      ["/@fs/home/user/app/frontend/node_modules/.vite/deps/react.js?v=123", "script", "/@fs/home/user/app/frontend/node_modules/.vite/deps/react.js?v=123"],
      ["/@fs/home/user/app/owner.js", "script", "abort"], ["/@id/api/customers.js", "script", "abort"],
      ["/_next/static/chunks/%5Bapp%5D.js", "script", "/_next/static/chunks/%5Bapp%5D.js"],
      ["/_next/image?url=%2Fhero.jpg", "image", "/hero.jpg"], ["/hero.svg", "image", "/hero.svg"],
    ] as const) {
      const fetch = vi.fn(async () => ({ status: () => 200 }));
      const abort = vi.fn(async () => {});
      const fulfill = vi.fn();
      await intercept({ request: () => ({ url: () => local + path, method: () => "GET", resourceType: () => type }), fetch, abort, fulfill });
      if (expected.startsWith("/")) {
        expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ url: local + expected, maxRedirects: 0 }));
      } else {
        expect(fetch).not.toHaveBeenCalled();
        if (expected === "abort") expect(abort).toHaveBeenCalledOnce();
        else expect(fulfill).toHaveBeenCalledWith(expect.objectContaining({ body: expected }));
      }
    }
  });

  it("reports only fixed stages, even for arbitrary stdout and command errors", async () => {
    const report = vi.fn();
    const run = vi.fn()
      .mockResolvedValueOnce({ stdout: "COVER_STAGE:document", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "COVER_STAGE:private-content", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: jpeg + "private-content", exitCode: 0 })
      .mockRejectedValueOnce(new Error("private-content"));
    for (const url of ["invalid", origin, origin, origin, origin]) expect(await captureLiveCover(active(run), url, report)).toBeNull();
    expect(report.mock.calls.flat()).toEqual(["url-mismatch", "document", "invalid-image", "invalid-image", "command"]);
  });

  it("skips foreign URLs, expired runtimes and malformed output without retrying", async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error("stopped")).mockResolvedValueOnce({ stdout: "invalid", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: jpeg, exitCode: 1 });
    for (const url of ["invalid", origin + "?private=1", origin + ".example.org", origin + "/other"]) {
      expect(await captureLiveCover(active(run), url)).toBeNull();
    }
    expect(run).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) expect(await captureLiveCover(active(run), origin)).toBeNull();
    expect(run).toHaveBeenCalledTimes(3);
  });
});
