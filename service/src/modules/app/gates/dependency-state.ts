import type { Sandbox } from "e2b";
import type { SessionRecord } from "@/lib/e2b-sessions";

// Never trust a manifest alone. Compare the lock and installed tree against a
// previously prepared sandbox, including changes inside an installed package.
export const inspectInstallation = String.raw`node <<'STUDIO_DEPS'
const fs = require("node:fs");
const crypto = require("node:crypto");
const digest = crypto.createHash("sha256");
const add = value => digest.update(value).update("\0");
const json = (file, code = 14) => {
  try { const bytes = fs.readFileSync(file); add(bytes); return JSON.parse(bytes); }
  catch { process.exit(code); }
};
const pkg = json("package.json", 11);
// Snapshot restores may run npm install --no-package-lock. npm still writes
// its hidden lock. Never treat a present but broken root lock as absent.
const hasLock = !!fs.lstatSync("package-lock.json", { throwIfNoEntry: false });
if (!hasLock) add("no-root-lock");
const lock = hasLock ? json("package-lock.json", 12) : null;
const installed = json("node_modules/.package-lock.json", 13);
if (pkg.workspaces || (hasLock && !lock?.packages) || !installed.packages || !fs.existsSync("node_modules/.bin/tsc")) process.exit(15);
for (const name of Object.keys({...pkg.dependencies, ...pkg.devDependencies})) {
  if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name)) process.exit(16);
  const key = "node_modules/" + name;
  const version = (lock ?? installed).packages[key]?.version;
  if (!version || version !== installed.packages[key]?.version || version !== json(key + "/package.json").version) process.exit(17);
}
if (!hasLock || process.env.STUDIO_CHECK_TREE === "1") {
  // The hidden lock has resolved versions but no root dependency ranges.
  // Check npm's actual tree locally, including missing transitive packages.
  const result = require("node:child_process").spawnSync("npm", [
    "ls", "--all", "--offline", "--ignore-scripts", "--legacy-peer-deps"
  ], { timeout: 5000, stdio: "ignore" });
  if (result.status !== 0) process.exit(19);
}
add(JSON.stringify([process.version, process.execPath, process.platform, process.arch, process.versions.modules, process.env.NODE_ENV, process.env.NODE_OPTIONS]));
for (const name of [".npmrc", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", ".env", ".env.local"]) {
  if (fs.existsSync(name)) { add(name); add(fs.readFileSync(name)); }
}
// Vite's transient optimized bundles are not installed dependencies.
function visit(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const path = dir + "/" + item.name;
    if (path === "node_modules/.vite" || path === "node_modules/.vite-temp") continue;
    const stat = fs.lstatSync(path, { bigint: true });
    add(path);
    add([stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs, stat.mode].join(":"));
    if (item.isDirectory()) visit(path);
    if (item.isSymbolicLink() && !fs.realpathSync(path).startsWith(process.cwd() + "/node_modules/")) process.exit(18);
  }
}
visit("node_modules");
console.log("install:" + digest.digest("hex"));
STUDIO_DEPS`;

// Only a fixed reason code crosses the diagnostic boundary, never npm output.
const missReasons: Record<number, string> = {
  11: "manifest", 12: "lock", 13: "installed-lock", 14: "package",
  15: "layout", 16: "package-name", 17: "version", 18: "external-link", 19: "tree",
};

export async function installationId(sandbox: Sandbox, workDir: string, miss?: (reason: string) => void, cold = false): Promise<string | undefined> {
  try {
    const result = await sandbox.commands.run(cold ? "STUDIO_CHECK_TREE=1 " + inspectInstallation : inspectInstallation, { cwd: workDir, timeoutMs: 8_000, requestTimeoutMs: 12_000 });
    const value = result.stdout.trim();
    if (!result.exitCode && /^install:[a-f0-9]{64}$/.test(value)) return value;
    miss?.(missReasons[result.exitCode] ?? "invalid-result");
  } catch (error) {
    const code = (error as { exitCode?: unknown } | null)?.exitCode;
    miss?.(typeof code === "number" ? missReasons[code] ?? "inspection" : "transport");
  }
}

export function runtimeKey(session: SessionRecord) {
  if (!session.userId || !session.buildSessionId || !session.sessionId || !session.sandboxId ||
      !session.workDir || !session.previewUrl || !Number.isInteger(session.generation)) return;
  return JSON.stringify([session.userId, session.buildSessionId, session.sessionId, session.sandboxId, session.generation, session.workDir, session.previewUrl]);
}

// SessionRecord is reloaded from Redis between turns. Keep only bounded,
// optional evidence in this worker. Restarts and sandbox replacement miss.
export function recentEvidence<T>() {
  const cache = new Map<string, { at: number; value: T }>();
  return {
    get(session: SessionRecord) {
      const key = runtimeKey(session);
      const entry = key && cache.get(key);
      if (entry && Date.now() - entry.at < 15 * 60_000) return entry.value;
    },
    set(session: SessionRecord, value: T | undefined) {
      const key = runtimeKey(session);
      if (!key) return;
      cache.delete(key);
      if (value === undefined) return;
      if (cache.size >= 100) cache.delete(cache.keys().next().value!);
      cache.set(key, { value, at: Date.now() });
    },
  };
}
