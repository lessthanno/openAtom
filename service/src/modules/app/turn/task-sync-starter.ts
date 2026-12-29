// Framework-independent transport for newly approved, server-backed task lists.
// Only the form draft and its opaque operation ID are temporary browser data.
// The UI and backend are generated independently and checked by real actions.
export const taskSyncPath = "frontend/src/taskSync.ts";

export const taskSyncSource = `export type TaskRow = { id: string; title: string; completed: boolean; version: number };
export type TaskState<T extends TaskRow> = {
  tasks: T[]; draft: string; phase: "checking" | "saving" | "ready" | "offline"; conflict: boolean; needsSync: boolean;
};

export function connectTasks<T extends TaskRow>(render: (view: TaskState<T>) => void) {
  let tasks: T[] = [], draft = "", player = "";
  let phase: TaskState<T>["phase"] = "checking";
  let pending: { title: string; opId: string } | undefined;
  let active = true, onlineDuringRead = false, conflict = false, needsSync = false;
  const publish = () => { if (active) render({ tasks, draft, phase, conflict, needsSync }); };
  const draftKey = () => "task-draft:" + player;

  function identify() {
    const saved = localStorage.getItem("playerId");
    if (player && player !== saved) throw Error("Identity changed");
    if (player) return;
    const id = saved || crypto.randomUUID();
    if (!saved) localStorage.setItem("playerId", id);
    player = id;
    try {
      const item = JSON.parse(sessionStorage.getItem(draftKey()) || "null");
      if (!draft && typeof item?.draft === "string") draft = item.draft;
      if (typeof item?.pending?.title === "string" && typeof item.pending.opId === "string") pending = item.pending;
    } catch { /* Keep the in-memory draft when tab storage is unavailable. */ }
    if (draft) publish();
  }

  function remember() {
    if (!player) return;
    try {
      if (draft || pending) sessionStorage.setItem(draftKey(), JSON.stringify({ draft, pending }));
      else sessionStorage.removeItem(draftKey());
    } catch { /* The current form is still editable. */ }
  }

  async function request(method: string, suffix = "", body?: unknown) {
    identify();
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 12000);
    try {
      const response = await fetch("/api/tasks" + suffix, {
        method, cache: "no-store", signal: abort.signal,
        headers: { "X-Player": player, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (method !== "GET") return response.status;
      if (!response.ok) throw Error("Read failed");
      const data = await response.json();
      if (!Array.isArray(data?.tasks) || !data.tasks.every((row: TaskRow) =>
        typeof row?.id === "string" && row.id && typeof row.title === "string" &&
        typeof row.completed === "boolean" && Number.isSafeInteger(row.version) && row.version > 0
      )) throw Error("Invalid list");
      return data.tasks as T[];
    } finally { clearTimeout(timeout); }
  }

  async function read() {
    phase = "checking";
    while (active) {
      onlineDuringRead = false;
      publish();
      try {
        const rows = await request("GET");
        if (!active || typeof rows === "number") return false;
        const versions = new Map(tasks.map(task => [task.id, task.version]));
        if (rows.some(row => row.version < (versions.get(row.id) ?? 0))) throw Error("Stale list");
        tasks = rows;
        if (pending && rows.some(row => row.id === pending?.opId)) {
          if (draft.trim() === pending.title) draft = "";
          pending = undefined;
        }
        remember();
        needsSync = false;
        phase = "ready";
      } catch {
        // A reconnect can precede rejection of the old GET. Coalesce that
        // burst into one fresh read, never replay the preceding mutation.
        needsSync = true;
        if (onlineDuringRead) continue;
        phase = "offline";
      }
      publish();
      return phase === "ready";
    }
    return false;
  }

  async function write(method: "PATCH" | "DELETE" | "POST", suffix: string, body?: unknown) {
    if (!active || phase !== "ready") return false;
    phase = "saving";
    conflict = false;
    publish();
    let acknowledged = false;
    try {
      const status = await request(method, suffix, body);
      conflict = status === 409;
      acknowledged = typeof status === "number" && status >= 200 && status < 300;
    } catch { /* The server may have committed. Only the GET below can settle the list. */ }
    return active && await read() && acknowledged;
  }

  async function add(fields: Record<string, unknown> = {}) {
    const title = draft.trim();
    if (!active || phase !== "ready" || !title) return false;
    if (pending?.title !== title) pending = { title, opId: crypto.randomUUID() };
    remember();
    const opId = pending.opId;
    await write("POST", "", { ...fields, title, opId });
    return active && phase === "ready" && tasks.some(row => row.id === opId);
  }

  function reconnect() {
    if (phase === "checking") onlineDuringRead = true;
    else if (phase === "offline") void read();
  }
  window.addEventListener("online", reconnect);
  void read();
  return {
    setDraft(text: string) { if (active) { draft = text; remember(); publish(); } },
    add, write,
    retry() { if (active && phase === "offline") void read(); },
    dispose() { active = false; window.removeEventListener("online", reconnect); },
  };
}
`;
