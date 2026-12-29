import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { ModuleKind, ScriptTarget, transpile } from "typescript";
import { describe, expect, it, vi } from "vitest";
import { progressStarter } from "@/modules/app/turn/progress-starter";
import { BROWSER_DELIVERY_GATE_SOURCE } from "@/modules/app/browser-delivery-gate-source";

const files = ["backend/src/db.ts", "backend/src/routes.ts", "frontend/src/App.tsx"].map((path) => ({
  path,
  text: readFileSync(resolve(__dirname, "../../../../../platform/e2b-sandbox/webapp-scaffold", path), "utf8"),
}));

function seed(vue: boolean, path: string) {
  const source = progressStarter(files, vue).find((file) => file.path === path)!.data;
  return transpile(source, { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 });
}

const position = (score: number) => ({
  board: [
    [2, 0],
    [0, 2],
  ],
  score,
  best: score,
  gameOver: false,
});
const player = randomUUID();
function storage() {
  const entries = new Map<string, string>([["playerId", player]]);
  return {
    entries,
    get length() {
      return entries.size;
    },
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
    key: (index: number) => [...entries.keys()][index] ?? null,
  };
}

function mount(vue: boolean, fetch: typeof globalThis.fetch, localStorage = storage()) {
  const window = new EventTarget();
  const exports: Record<string, Function> = {};
  const refs: Array<{ value: unknown }> = [];
  const ref = (value: unknown) => {
    const r = { value };
    refs.push(r);
    return r;
  };
  let initialize!: () => void | (() => void);
  let dispose = () => {};
  const runtime = vue
    ? { ref, shallowRef: ref, onMounted: (f: typeof initialize) => (initialize = f), onUnmounted: (f: () => void) => (dispose = f) }
    : {
        useEffect: (f: typeof initialize) => (initialize = f),
        useRef: (current: unknown) => ({ current }),
        useState: (value: unknown) => {
          const r = ref(value);
          return [value, (next: unknown) => (r.value = next)];
        },
      };
  runInNewContext(seed(vue, "frontend/src/useSavedGame.ts"), {
    exports,
    crypto: { randomUUID },
    window,
    fetch,
    localStorage,
    require: () => runtime,
  });
  const hook = exports.useSavedGame(() => position(0));
  dispose = initialize() || dispose;
  return {
    save: (score: number) => hook.saveGame(position(score)),
    get game() {
      return refs[0].value;
    },
    get error() {
      return refs[1].value;
    },
    get conflict() {
      return refs[2].value;
    },
    online: () => window.dispatchEvent(new Event("online")),
    dispose,
  };
}
const zero = { revision: "0", stamp: "", state: null };
const response = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });

describe.each([true, false])("executable progress starter, Vue=%s", (vue) => {
  it("clears the offline warning after a successful first read, ignores late failures and never writes defaults", async () => {
    let reject!: (error: Error) => void;
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, fail) => {
            reject = fail;
          })
      )
      .mockResolvedValueOnce(response({ revision: "7", stamp: randomUUID(), state: position(8) }));
    const tab = mount(vue, request);
    await vi.waitFor(() => expect(tab.error).toBe(true));
    expect(tab.game).toBeNull();
    tab.save(4);
    tab.online();
    tab.online();
    await vi.waitFor(() => expect(tab.game).toEqual(position(8)));
    reject(new Error("late timeout"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tab.error).toBe(false);
    expect(tab.conflict).toBe(false);
    expect(request.mock.calls.every(([, options]) => !options.method)).toBe(true);
    tab.dispose();
  });

  it("drops only the losing branch, freezes the stale tab and never retries a conflict as a fresh write", async () => {
    const shared = storage();
    let accepted = zero as { revision: string; stamp: string; state: ReturnType<typeof position> | null };
    const request = vi.fn(async (_url, options) => {
      if (!options.method) return response(accepted);
      const body = JSON.parse(options.body);
      if (body.previous !== accepted.stamp) return response({ error: "Stale save" }, 409);
      accepted = body;
      return response({ ...body, saved: true });
    });
    const winner = mount(vue, request, shared),
      stale = mount(vue, request, shared);
    await vi.waitFor(() => expect([winner.game, stale.game]).toEqual([position(0), position(0)]));
    winner.save(8);
    await vi.waitFor(() => expect(shared.length).toBe(1));
    stale.save(4);
    stale.save(12);
    await vi.waitFor(() => expect(stale.game).toEqual(position(8)));
    expect(stale.conflict).toBe(true);
    expect(stale.error).toBe(true);
    stale.save(24);
    stale.online();
    expect(request.mock.calls.filter(([, o]) => o.method === "PUT")).toHaveLength(2);
    expect(accepted.state).toEqual(position(8));
    expect(shared.length).toBe(1);
    stale.dispose();
    const fresh = mount(vue, request, shared);
    await vi.waitFor(() => expect(fresh.game).toEqual(position(8)));
    fresh.save(16);
    await vi.waitFor(() => expect(accepted.state).toEqual(position(16)));
    expect(fresh.conflict).toBe(false);
    fresh.dispose();
    winner.dispose();
  });

  it("serializes fast actions, coalesces pending positions and drains after a lost acknowledgement", async () => {
    const shared = storage();
    const request = vi
      .fn()
      .mockResolvedValueOnce(response(zero))
      .mockRejectedValueOnce(new Error("lost response"))
      .mockImplementation(async (_url, options) => response({ saved: true, ...JSON.parse(options.body) }));
    const tab = mount(vue, request, shared);
    await vi.waitFor(() => expect(tab.game).toEqual(position(0)));
    tab.save(4);
    tab.save(8);
    tab.save(16);
    await vi.waitFor(() => expect(tab.error).toBe(true));
    expect(request).toHaveBeenCalledTimes(2);
    expect(shared.length).toBe(3);
    tab.online();
    await vi.waitFor(() => expect(shared.length).toBe(1));
    const [first, retry, last] = request.mock.calls.slice(1).map(([, o]) => JSON.parse(o.body));
    expect(first).toEqual(retry);
    expect(last).toMatchObject({ revision: 2, previous: first.stamp, state: position(16) });
    expect(tab.error).toBe(false);
    tab.dispose();
  });

  it("resumes only the durable pending chain descending from the acknowledged stamp after a reload", async () => {
    const shared = storage();
    const request = vi.fn().mockResolvedValueOnce(response(zero)).mockRejectedValueOnce(new Error("offline"));
    const tab = mount(vue, request, shared);
    await vi.waitFor(() => expect(tab.game).toEqual(position(0)));
    tab.save(4);
    tab.save(12);
    await vi.waitFor(() => expect(tab.error).toBe(true));
    tab.dispose();
    const committed = JSON.parse(request.mock.calls[1][1].body);
    const next = vi
      .fn()
      .mockResolvedValueOnce(response(committed))
      .mockImplementation(async (_url, options) => response({ saved: true, ...JSON.parse(options.body) }));
    const fresh = mount(vue, next, shared);
    await vi.waitFor(() => expect(shared.length).toBe(1));
    expect(next).toHaveBeenCalledTimes(2);
    expect(JSON.parse(next.mock.calls[1][1].body)).toMatchObject({ revision: 2, previous: committed.stamp, state: position(12) });
    expect(fresh.game).toEqual(position(12));
    fresh.dispose();
  });
});

it("adds an isolated offline and competing-writer probe only to the new board contract", () => {
  expect(BROWSER_DELIVERY_GATE_SOURCE).toContain('if (manifest.progressContract === "cas-v1")');
  expect(BROWSER_DELIVERY_GATE_SOURCE).toContain("await verifyProgressRecovery(browser, origin, token, page)");
  expect(BROWSER_DELIVERY_GATE_SOURCE).toContain("stale.status !== 409");
});

// Same optional real scaffold dependency as data-runtime.test.ts. No network or persistent database.
it.runIf(process.env.STUDIO_TEST_SCAFFOLD_MODULES)(
  "rejects a losing branch, revision jumps and repeated changed payloads in real Hono + PGlite",
  async () => {
    const load = createRequire(resolve(process.env.STUDIO_TEST_SCAFFOLD_MODULES!, "../package.json"));
    const { PGlite } = load("@electric-sql/pglite");
    const { Hono } = load("hono");
    const db = await PGlite.create("memory://");
    try {
      const migrations: Record<string, Function> = {};
      runInNewContext(seed(true, "backend/src/db.ts"), { exports: migrations, require: load });
      await migrations.runMigrations(db);
      const api: Record<string, Function> = {};
      runInNewContext(seed(true, "backend/src/routes.ts"), { exports: api, require: () => ({ getDb: async () => db }) });
      const app = new Hono();
      api.registerRoutes(app);
      const send = (body?: unknown, who = player) =>
        app.request("/api/progress", {
          headers: { "Content-Type": "application/json", "X-Player": who },
          ...(body ? { method: "PUT", body: JSON.stringify(body) } : {}),
        });
      expect(await (await send()).json()).toEqual(zero);
      const a = { revision: 1, previous: "", stamp: randomUUID(), state: position(4) };
      const b = { ...a, stamp: randomUUID(), state: position(8) };
      const responses = await Promise.all([send(a), send(b)]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      const [winner, loser] = responses[0].ok ? [a, b] : [b, a];
      expect((await send(winner)).status).toBe(200);
      expect((await send({ ...winner, state: position(100) })).status).toBe(409);
      const write = { revision: 2, previous: loser.stamp, stamp: randomUUID(), state: position(12) };
      expect((await send(write)).status).toBe(409);
      expect((await send({ ...write, previous: winner.stamp, revision: 6 })).status).toBe(409);
      expect(await (await send()).json()).toEqual({ revision: "1", stamp: winner.stamp, state: winner.state });
      expect((await send({ ...write, previous: winner.stamp })).status).toBe(200);
      expect((await send(winner)).status).toBe(409);
      expect(await (await send()).json()).toEqual({ revision: "2", stamp: write.stamp, state: write.state });
      expect(await (await send(undefined, randomUUID())).json()).toEqual(zero);
    } finally {
      await db.close();
    }
  },
  45000
);
