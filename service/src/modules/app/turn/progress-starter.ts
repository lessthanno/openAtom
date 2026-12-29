import type { WorkspaceSnapshot } from "@atoms-demo/harness";

// Seed the actual save path and its tests together, before the first model write.
// There is no game logic or simulated result here. The UI must still pass a real reload.
const migration = '  "002_player_progress": `CREATE TABLE IF NOT EXISTS player_progress (player TEXT PRIMARY KEY, revision BIGINT NOT NULL, state JSONB NOT NULL);`,\n';

const api = `
  // A random per-browser capability, never a URL parameter or a shared default.
  const player = (key?: string) => key && /^[A-Za-z0-9_-]{20,80}$/.test(key) ? key : null;
  app.get("/api/progress", async c => {
    const id = player(c.req.header("X-Player"));
    if (!id) return c.json({ error: "Missing player" }, 400);
    const { rows } = await (await getDb()).query("SELECT state, revision::text FROM player_progress WHERE player=$1", [id]);
    c.header("Cache-Control", "no-store");
    return c.json(rows[0] ?? { state: null, revision: "0" });
  });
  app.put("/api/progress", async c => {
    const id = player(c.req.header("X-Player"));
    const body = await c.req.json().catch(() => null);
    if (!id || !Number.isSafeInteger(body?.revision) || body.revision < 1 || !Array.isArray(body.state?.board) ||
        !Number.isSafeInteger(body.state.score) || !Number.isSafeInteger(body.state.best) ||
        body.state.score < 0 || body.state.best < body.state.score || typeof body.state.gameOver !== "boolean") {
      return c.json({ error: "Invalid save" }, 400);
    }
    const state = JSON.stringify(body.state);
    if (state.length > 32768) return c.json({ error: "Save too large" }, 413);
    const { rows } = await (await getDb()).query(
      "INSERT INTO player_progress VALUES ($1,$2,$3) ON CONFLICT (player) DO UPDATE SET state=EXCLUDED.state,revision=EXCLUDED.revision " +
      "WHERE player_progress.revision < EXCLUDED.revision OR (player_progress.revision = EXCLUDED.revision AND player_progress.state = EXCLUDED.state) RETURNING revision",
      [id, body.revision, state]);
    return rows.length ? c.json({ saved: true }) : c.json({ error: "Stale save" }, 409);
  });
  app.delete("/api/progress", async c => {
    const id = player(c.req.header("X-Player"));
    if (!id || (await c.req.json().catch(() => null))?.player !== id) return c.json({ error: "Invalid player" }, 400);
    await (await getDb()).query("DELETE FROM player_progress WHERE player=$1", [id]);
    return c.json({ deleted: true });
  });
`;

const write = `  async function write(id: string, body: string) {
    const key = "pending:" + id;
    try {
      const res = await fetch("/api/progress", { method: "PUT", keepalive: true, body,
        headers: { "Content-Type": "application/json", "X-Player": id } });
      if (!res.ok) throw new Error("Save failed");
      if (localStorage.getItem(key) === body) {
        localStorage.removeItem(key);
        setError(false);
      }
    } catch { if (localStorage.getItem(key) === body) setError(true); }
  }

`;
const load = `    let active = true;
    async function load() {
      try {
        const id = localStorage.getItem("playerId") || crypto.randomUUID();
        localStorage.setItem("playerId", id);
        const res = await fetch("/api/progress", { headers: { "X-Player": id }, cache: "no-store" });
        if (!res.ok) throw new Error("Load failed");
        const saved = await res.json();
        if (!active) return;
        const key = "pending:" + id;
        const raw = localStorage.getItem(key);
        const pending = raw && JSON.parse(raw);
        const newer = pending && pending.revision > Number(saved.revision);
        player.current = id;
        version.current = Number(newer ? pending.revision : saved.revision);
        setGame(newer ? pending.state : saved.state ?? initial.current());
        if (newer) void write(id, raw!);
        else if (raw) localStorage.removeItem(key);
      } catch { if (active) setError(true); }
    }
    void load();
    const retry = () => {
      const id = player.current;
      if (!id) return void load();
      const body = localStorage.getItem("pending:" + id);
      if (body) void write(id, body);
    };
    window.addEventListener("online", retry);
`;
const save = `    const state = { ...next, best: Math.max(game.best, next.best, next.score) };
    const body = JSON.stringify({ revision: ++version.current, state });
    try { localStorage.setItem("pending:" + player.current, body); }
    catch { setError(true); return; }
`;
const vueClient = `import { onMounted, onUnmounted, shallowRef, ref } from "vue";

type Position = { board: number[][]; score: number; best: number; gameOver: boolean };

export function useSavedGame<T extends Position>(start: () => T) {
  const position = shallowRef<T | null>(null);
  const error = ref(false);
  const setError = (value: boolean) => { error.value = value; };
  const setGame = (value: T) => { position.value = value; };
  const version = { current: 0 }, initial = { current: start }, player = { current: "" };
${write}
  let dispose = () => {};
  onMounted(() => {
${load}    dispose = () => { active = false; window.removeEventListener("online", retry); };
  });
  onUnmounted(() => dispose());

  function saveGame(next: T) {
    const game = position.value;
    if (!game || !player.current || next === game) return;
${save}    setGame(state);
    void write(player.current, body);
  }
  return { game: position, saveGame, error };
}
`;

const client = `import { useEffect, useRef, useState } from "react";

type Position = { board: number[][]; score: number; best: number; gameOver: boolean };

export function useSavedGame<T extends Position>(start: () => T) {
  const [game, setGame] = useState<T | null>(null);
  const [error, setError] = useState(false);
  const version = useRef(0);
  const initial = useRef(start);
  const player = useRef("");

${write}  useEffect(() => {
${load}    return () => { active = false; window.removeEventListener("online", retry); };
  }, []);

  function saveGame(next: T) {
    if (!game || !player.current || next === game) return;
${save}    setGame(state);
    void write(player.current, body);
  }

  return { game, saveGame, error };
}
`;

const token = "{{probeToken}}";
const request = { url: "/api/progress", headers: { "X-Player": token } };
const manifest = {
  version: 1,
  interactions: [{
    name: "Resume saved progress", restoreAfterReload: true, restoreBoard: true,
    steps: Array.from({ length: 8 }, (_, i) => ({
      action: "press", selector: "main", value: ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"][i % 4],
    })),
    expect: { selector: "[data-resume-score]" },
  }],
  persistence: [{
    write: { ...request, method: "PUT", body: { revision: 1, state: { board: [[2, 0], [0, 2]], score: 0, best: 0, gameOver: false, tag: token } } },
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
