import type { WorkspaceSnapshot } from "@atoms-demo/harness";

// Seed the actual save path and its tests together, before the first model write.
// There is no game logic or simulated result here. The UI must still pass a real reload.
const migration = '  "002_player_progress": `CREATE TABLE IF NOT EXISTS player_progress (player TEXT PRIMARY KEY, revision BIGINT NOT NULL, state JSONB NOT NULL, stamp TEXT NOT NULL);`,\n';

const api = `
  // A random per-browser capability, never a URL parameter or a shared default.
  const player = (key?: string) => key && /^[A-Za-z0-9_-]{20,80}$/.test(key) ? key : null;
  app.get("/api/progress", async c => {
    const id = player(c.req.header("X-Player"));
    if (!id) return c.json({ error: "Missing player" }, 400);
    const { rows } = await (await getDb()).query("SELECT state, revision::text, stamp FROM player_progress WHERE player=$1", [id]);
    c.header("Cache-Control", "no-store");
    return c.json(rows[0] ?? { state: null, revision: "0", stamp: "" });
  });
  app.put("/api/progress", async c => {
    const id = player(c.req.header("X-Player"));
    const body = await c.req.json().catch(() => null);
    if (!id || !Number.isSafeInteger(body?.revision) || body.revision < 1 || !Array.isArray(body.state?.board) ||
        typeof body.stamp !== "string" || !player(body.stamp) || typeof body.previous !== "string" ||
        (body.revision === 1 ? body.previous !== "" : !player(body.previous)) || body.stamp === body.previous ||
        !Number.isSafeInteger(body.state.score) || !Number.isSafeInteger(body.state.best) ||
        body.state.score < 0 || body.state.best < body.state.score || typeof body.state.gameOver !== "boolean") {
      return c.json({ error: "Invalid save" }, 400);
    }
    const state = JSON.stringify(body.state);
    if (state.length > 32768) return c.json({ error: "Save too large" }, 413);
    // A revision number alone cannot distinguish two writers that both proposed N+1.
    // The next save must descend from the exact position that actually committed.
    const db = await getDb();
    const args = [id, body.revision, state, body.stamp];
    const result = body.revision === 1
      ? await db.query("INSERT INTO player_progress (player,revision,state,stamp) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING revision", args)
      : await db.query("UPDATE player_progress SET revision=$2,state=$3,stamp=$4 WHERE player=$1 AND revision=$2::bigint-1 AND stamp=$5 RETURNING revision", [...args, body.previous]);
    // Retry after a lost acknowledgement is safe only for the same committed operation.
    if (!result.rows.length && !(await db.query("SELECT 1 FROM player_progress WHERE player=$1 AND revision=$2 AND state=$3 AND stamp=$4", args)).rows.length) {
      return c.json({ error: "Stale save" }, 409);
    }
    return c.json({ saved: true, revision: body.revision, stamp: body.stamp });
  });
  app.delete("/api/progress", async c => {
    const id = player(c.req.header("X-Player"));
    if (!id || (await c.req.json().catch(() => null))?.player !== id) return c.json({ error: "Invalid player" }, 400);
    await (await getDb()).query("DELETE FROM player_progress WHERE player=$1", [id]);
    return c.json({ deleted: true });
  });
`;

const shared = `// @atoms-progress-cas-v1
type Position = { board: number[][]; score: number; best: number; gameOver: boolean };
type Version = { revision: number; stamp: string };
type Save<T> = Version & { previous: string; state: T };

function openSession<T extends Position>(
  start: () => T, show: (position: T) => void, setError: (value: boolean) => void, setConflict: (value: boolean) => void,
) {
  let active = true, writing = false, locked = false, read = 0;
  let player = "";
  let current: T | null = null;
  let committed: Version = { revision: 0, stamp: "" };
  // Keep one immutable request in flight and only the latest position behind it.
  const queue: Save<T>[] = [];
  const prefix = () => "pending:" + player + ":";
  function forget(item: Save<T>) {
    try { localStorage.removeItem(prefix() + item.stamp); } catch { /* A confirmed or superseded operation cannot be replayed. */ }
  }

  async function flush() {
    if (!active || locked || writing || !queue.length) return;
    writing = true;
    try {
      while (active && queue.length) {
        const item = queue[0];
        const response = await fetch("/api/progress", {
          method: "PUT", keepalive: true, body: JSON.stringify(item),
          headers: { "Content-Type": "application/json", "X-Player": player },
        });
        if (!active) return;
        if (response.status === 409) {
          // Never renumber an old branch to force it through. Only reload unlocks this tab.
          locked = true;
          queue.splice(0).forEach(forget);
          setError(true);
          setConflict(true);
          await load();
          return;
        }
        if (!response.ok) throw new Error("Save failed");
        const ack = await response.json();
        if (!active) return;
        if (ack?.saved !== true || ack.stamp !== item.stamp || ack.revision !== item.revision) throw new Error("Unconfirmed save");
        committed = item;
        queue.shift();
        forget(item);
      }
      if (active) setError(false);
    } catch { if (active) setError(true); }
    finally { writing = false; }
  }

  function recover() {
    // An interrupted tab can resume only requests derived from the current server position.
    const pending: Save<T>[] = [];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix())) continue;
      try {
        const item: Save<T> = JSON.parse(localStorage.getItem(key) || "null");
        if (!item || key !== prefix() + item.stamp || !Number.isSafeInteger(item.revision) || !Array.isArray(item.state?.board)) continue;
        if (item.revision <= committed.revision) forget(item);
        else pending.push(item);
      } catch { /* Ignore a malformed entry without replacing the server position. */ }
    }
    let base = committed;
    while (queue.length < 2) {
      const next = pending.find(item => item.previous === base.stamp && item.revision === base.revision + 1);
      if (!next) break;
      queue.push(next);
      base = next;
    }
  }

  async function load() {
    const ticket = ++read;
    try {
      if (!player) {
        const id = localStorage.getItem("playerId") || crypto.randomUUID();
        localStorage.setItem("playerId", id);
        player = id;
      }
      const res = await fetch("/api/progress", { headers: { "X-Player": player }, cache: "no-store" });
      if (!res.ok) throw new Error("Load failed");
      const saved = await res.json();
      if (!active || ticket !== read) return;
      const revision = Number(saved.revision);
      if (!Number.isSafeInteger(revision) || revision < 0 || typeof saved.stamp !== "string" ||
          (revision === 0 ? saved.state !== null || saved.stamp !== "" : !saved.stamp || !Array.isArray(saved.state?.board))) {
        throw new Error("Invalid progress");
      }
      committed = { revision, stamp: saved.stamp };
      if (!locked) recover();
      const position: T = queue.at(-1)?.state ?? saved.state ?? start();
      current = position;
      show(position);
      if (!locked) {
        setError(false);
        if (queue.length) void flush();
      }
    } catch { if (active && ticket === read) setError(true); }
  }

  function save(next: T) {
    if (!active || locked || !current || next === current) return;
    const state = { ...next, best: Math.max(current.best, next.best, next.score) };
    const base = queue[0] ?? committed;
    try {
      const item = { revision: base.revision + 1, previous: base.stamp, stamp: crypto.randomUUID(), state };
      localStorage.setItem(prefix() + item.stamp, JSON.stringify(item));
      if (queue.length > 1) forget(queue.pop()!);
      queue.push(item);
    } catch { setError(true); return; }
    current = state;
    show(state);
    void flush();
  }

  const retry = () => {
    if (locked) return;
    if (!current) void load();
    else if (queue.length) void flush();
  };
  window.addEventListener("online", retry);
  void load();
  return { save, dispose() { active = false; window.removeEventListener("online", retry); } };
}
`;
const vueClient = `import { onMounted, onUnmounted, shallowRef, ref } from "vue";

${shared}
export function useSavedGame<T extends Position>(start: () => T) {
  const game = shallowRef<T | null>(null);
  const error = ref(false), conflict = ref(false);
  let session: ReturnType<typeof openSession<T>> | undefined;
  onMounted(() => {
    session = openSession(start, value => { game.value = value; }, value => { error.value = value; }, value => { conflict.value = value; });
  });
  onUnmounted(() => session?.dispose());
  return { game, error, conflict, saveGame: (next: T) => session?.save(next) };
}
`;

const client = `import { useEffect, useRef, useState } from "react";

${shared}
export function useSavedGame<T extends Position>(start: () => T) {
  const [game, setGame] = useState<T | null>(null);
  const [error, setError] = useState(false);
  const [conflict, setConflict] = useState(false);
  const initial = useRef(start);
  const session = useRef<ReturnType<typeof openSession<T>> | null>(null);
  useEffect(() => {
    const instance = openSession(initial.current, value => setGame(value), setError, setConflict);
    session.current = instance;
    return () => { instance.dispose(); session.current = null; };
  }, []);
  return { game, error, conflict, saveGame: (next: T) => session.current?.save(next) };
}
`;

const token = "{{probeToken}}";
const request = { url: "/api/progress", headers: { "X-Player": token } };
const manifest = {
  version: 1,
  progressContract: "cas-v1",
  interactions: [{
    name: "Resume saved progress", restoreAfterReload: true, restoreBoard: true,
    steps: Array.from({ length: 8 }, (_, i) => ({
      action: "press", selector: "main", value: ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"][i % 4],
    })),
    expect: { selector: "[data-resume-score]" },
  }],
  persistence: [{
    write: { ...request, method: "PUT", body: { revision: 1, previous: "", stamp: token + "_save", state: { board: [[2, 0], [0, 2]], score: 0, best: 0, gameOver: false, tag: token } } },
    read: request,
    cleanup: { ...request, method: "DELETE", body: { player: token } },
  }],
};

export function progressStarter(files: readonly Pick<WorkspaceSnapshot["files"][number], "path" | "text">[], vue = false) {
  const contents = new Map(files.map(f => [f.path, f.text]));
  const db = contents.get("backend/src/db.ts");
  const routes = contents.get("backend/src/routes.ts");
  const end = "};\n// ATOMS-MIGRATIONS-END";
  if (!contents.get("frontend/src/App.tsx")?.includes("ATOMS_TRANSIENT_SCAFFOLD_V1") ||
      contents.has("frontend/src/useSavedGame.ts") || contents.has(".atoms-delivery.json") ||
      !db?.includes(end) || db.includes("player_progress") ||
      !routes?.includes("export function registerRoutes(app: Hono): void {") ||
      !routes.trimEnd().endsWith("});\n}") || routes.includes("/api/progress")) return [];
  return [
    { path: "backend/src/db.ts", data: db.replace(end, migration + end) },
    { path: "backend/src/routes.ts", data: routes.slice(0, routes.lastIndexOf("}")) + api + "}\n" },
    { path: "frontend/src/useSavedGame.ts", data: vue ? vueClient : client },
    { path: ".atoms-delivery.json", data: JSON.stringify(manifest, null, 2) + "\n" },
  ];
}
