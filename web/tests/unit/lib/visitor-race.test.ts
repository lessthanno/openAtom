import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("reuses the visitor created while this tab waited for the lock", async () => {
  const { apiFetch } = await import("@/lib/apiUrl");
  let stored: string | null = null;
  vi.stubGlobal("navigator", { locks: { request: async (_: string, callback: () => Promise<string>) => {
    setTimeout(() => { stored = "visitor"; }, 0);
    return callback();
  } } });
  vi.stubGlobal("window", { localStorage: { getItem: () => stored } });
  const send = vi.fn(async (_: string, init: RequestInit) => new Response("", { status: 403 }));
  vi.stubGlobal("fetch", send);
  expect((await apiFetch("/api/session")).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(1);
  expect(new Headers(send.mock.calls[0][1].headers).get("authorization")).toBe("Bearer visitor");
});
