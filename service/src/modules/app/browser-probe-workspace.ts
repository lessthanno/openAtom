export const PROBE_WORKSPACE_SOURCE = String.raw`import { mkdtempSync, cpSync, symlinkSync, rmSync, lstatSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

// Probes must never mutate the preview database. Give the same source a fresh
// preview process, build cache, local database and origin for each gate invocation.
let isolated;
function discardProbeWorkspace() {
  if (!isolated) return;
  const { child, dir } = isolated;
  isolated = null;
  if (child?.pid) {
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
process.once("exit", discardProbeWorkspace);
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => process.exit(1));

async function startProbeWorkspace(manifestPath, checkApi = false) {
  const root = path.dirname(manifestPath);
  const dir = mkdtempSync(path.join(tmpdir(), "studio-check-"));
  isolated = { dir };
  const excluded = new Set([".git", ".next", "pgdata", "dist", "node_modules", ".harness-runtime", ".turbo"]);
  cpSync(root, dir, {
    recursive: true,
    filter: file => file === root || (!excluded.has(path.basename(file)) && !path.basename(file).startsWith(".env") && !lstatSync(file).isSymbolicLink()),
  });
  symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir");
  const freePort = () => new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
    });
  });
  const ports = new Set();
  while (ports.size < 3) ports.add(await freePort());
  const [port, vitePort, apiPort] = [...ports];
  const origin = "http://127.0.0.1:" + port;
  const legacy = !existsSync(path.join(dir, "frontend/vite.config.ts")) &&
    existsSync(path.join(dir, "app/page.tsx")) && existsSync(path.join(dir, "lib/db.ts")) &&
    JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).dependencies?.next;
  let args = [path.join(dir, "scripts/dev.mjs")];
  if (legacy) {
    const nextDir = path.join(dir, "node_modules/next");
    const major = parseInt(JSON.parse(readFileSync(path.join(nextDir, "package.json"), "utf8")).version, 10);
    args = [path.join(nextDir, "dist/bin/next"), "dev", ...(major >= 16 ? ["--webpack"] : []), "-H", "127.0.0.1", "-p", String(port)];
  }
  // This is an immutable copy. Do not restart its API on generated database
  // files or run an extra file watcher in a memory-constrained workspace.
  if (!legacy && existsSync(args[0])) {
    const original = readFileSync(args[0], "utf8");
    const stable = original.replace(/\[tsxBin, "watch", (?:"--clear-screen=false", )?"backend\/src\/index\.ts"\]/, '[tsxBin, "backend/src/index.ts"]');
    if (stable !== original) writeFileSync(args[0], stable);
  }
  const child = spawn(process.execPath, args, {
    cwd: dir, stdio: "ignore", detached: true,
    env: { PATH: process.env.PATH, HOME: dir, NEXT_TELEMETRY_DISABLED: "1", ATOMS_PREVIEW_PORT: String(port), ATOMS_VITE_PORT: String(vitePort), ATOMS_API_PORT: String(apiPort), DATABASE_URL: "pglite://" + path.join(dir, "pgdata") },
  });
  isolated.child = child;
  let failed = false;
  child.on("error", () => { failed = true; });
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline && !failed && child.exitCode === null && !child.signalCode) {
    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(5000), redirect: "manual" });
      await response.body?.cancel();
      if (response.ok && child.exitCode === null) {
        // Let the database initialize before any browser writes. Never replay a write.
        if (checkApi && !legacy) {
          const ready = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(8000), redirect: "manual" });
          await ready.body?.cancel();
          if (ready.status >= 500) throw new Error("Isolated API not ready");
        }
        isolated.origin = origin;
        return origin;
      }
    } catch {}
    await delay(150);
  }
  throw new Error("Isolated app did not start. Browser probes were blocked to protect preview data.");
}

async function protectProbeOrigin(page, origin) {
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (!["GET", "HEAD"].includes(request.method()) || url.origin === new URL(previewUrl).origin) return route.abort();
    return route.continue();
  });
}

`;
