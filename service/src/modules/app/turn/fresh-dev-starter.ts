import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Sandbox } from "e2b";

const APP = "/home/user/app";
const SCAFFOLD = "platform/e2b-sandbox/webapp-scaffold";
// Never ship a checkout, local configuration, dependency tree or build output.
const files = [
  "CLAUDE.md",
  "README.md",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "scripts/dev.mjs",
  "frontend/index.html",
  "frontend/vite.config.ts",
  "frontend/src/App.tsx",
  "frontend/src/index.css",
  "frontend/src/main.tsx",
  "frontend/src/placeholder.css",
  "frontend/src/vite-env.d.ts",
  "backend/tsconfig.json",
  "backend/src/db.ts",
  "backend/src/index.ts",
  "backend/src/routes.ts",
];

// SHA-256 of the stock Next starter (3d04f41 and b16da0a), including the
// English placeholder variant. A marker on the home page alone is insufficient.
const legacy: Record<string, string[]> = {
  "CLAUDE.md": ["5e65229df04efd9bf2474138d70ffe48fe86eb221660fa9314466486199f6581"],
  "app/globals.css": ["ee20abff2563077e384a76030d113f9bea9211158ba13025fef8aa891d448ad3"],
  "app/layout.tsx": ["b15798cd0e2d4deada71dd5408111364b2d0c496c376e0185dcd3aea80ef5933", "3aeb48355291d11cc544a10ae8b0c04b3f5194685b2b9fa316e7798b617618b1"],
  "app/page.tsx": ["0e19dc31650fa5a22dbcaa785e1815c45402ba23b055f418d9c15312b63765aa", "f4ccedd2bef290d1931510559300e50a08bf8dbc369ebad01bcf59742362d143"],
  "app/placeholder.module.css": ["926c80abd048088f4a3adb3859b441dd93de06b3a925402c337696c4ea48ded5"],
  "lib/db.ts": ["0ff7af6ceb56dcb57838bb0793aff5a472814f463a748802b8e7c865a5544172"],
  "next.config.ts": ["30590f17b0f92533fdac19b839dc4d9f67dc12d4948d994337dc89a66fae3344"],
  "package-lock.json": ["bccd578be62dd2cc1e62b564c9a8fd01356a4956768f86c2e5418dbcc65fb2d7", "fe1e203cb393201679fd108ec626ba4d8d902677132b866ac7444a3590d4ca46"],
  "package.json": ["bd4027148da329ff3d6e287d0279c395cb0ac24e1a88d6c2269cb5b339590ef4"],
  "scripts/dev-proxy.mjs": ["273ff6d7e1575c3ff88795a316c988556b6a71bf610dbdfa908af71c4ef2e5b1"],
  "tsconfig.json": ["07f31fe081d387198ef976918b853d55ea5dc7396bc5d14bf9ae19b7bb30596c"],
};

// Runs inside the sandbox. Only fixed paths, hashes and a server-generated UUID
// enter the command. No source or user-controlled filenames leave the sandbox.
const inspect = `
const fs = require("node:fs");
const app = "${APP}";
const legacy = ${JSON.stringify(legacy)};
const stat = path => fs.lstatSync(path, { throwIfNoEntry: false });
const ready = root => ${JSON.stringify([...files, "node_modules/vite/package.json", "node_modules/hono/package.json", "node_modules/tsx/package.json"])}
  .every(name => stat(root + "/" + name)?.isFile());
function inspect() {
  if (!stat(app)) return "missing";
  if (!stat(app).isDirectory()) return "protected";
  if (ready(app)) return "current";
  if (!fs.readdirSync(app).length) return "empty";
  let count = 0;
  function pristine(prefix) {
    for (const name of fs.readdirSync(app + "/" + prefix)) {
      const key = prefix + name;
      const path = app + "/" + key;
      const item = stat(path);
      if (item.isDirectory()) {
        if (key === "node_modules") continue;
        if (!["app", "lib", "scripts", "components", "components/ui", ".claude"].includes(key)) return false;
        if (!pristine(key + "/")) return false;
      } else {
        if (!item.isFile() || !Object.hasOwn(legacy, key) || item.size > 1048576) return false;
        const hash = require("node:crypto").createHash("sha256").update(fs.readFileSync(path)).digest("hex");
        if (!legacy[key].includes(hash)) return false;
        count++;
      }
    }
    return true;
  }
  return pristine("") && count === Object.keys(legacy).length ? "legacy" : "protected";
}`;

/** Only call directly after Sandbox.create for a new session, before any restore or user writes. */
export async function ensureFreshStudioScaffold(sandbox: Pick<Sandbox, "commands" | "files">, workDir: string, onInstall?: () => void) {
  if (workDir !== APP) throw new Error("Unexpected fresh sandbox path");
  const run = async (command: string, timeoutMs = 15_000) => {
    const result = await sandbox.commands.run(command, { cwd: "/home/user", timeoutMs, requestTimeoutMs: timeoutMs + 5_000 });
    if (result.exitCode !== 0) throw new Error("Fresh scaffold command failed");
    return result.stdout.trim();
  };
  const state = await run(`node -e '${inspect}\nconsole.log(inspect())'`);
  if (state === "current") return;
  if (!["missing", "empty", "legacy"].includes(state)) throw new Error("Refusing to replace an unrecognized workspace");

  onInstall?.();
  const root = await realpath(existsSync(resolve(SCAFFOLD)) ? resolve(SCAFFOLD) : resolve("..", SCAFFOLD));
  const stage = "/home/user/.atoms-starter-" + randomUUID();
  const entries = await Promise.all(
    files.map(async (name) => {
      const path = resolve(root, name);
      if ((await realpath(path)) !== path) throw new Error("Unexpected link in scaffold");
      return { path: stage + "/" + name, data: await readFile(path, "utf8") };
    })
  );
  await run(`mkdir -m 700 ${stage} && mkdir -p ${stage}/scripts ${stage}/backend/src ${stage}/frontend/src`);
  await sandbox.files.write(entries, { requestTimeoutMs: 30_000 });
  await run(`cd ${stage} && npm ci --ignore-scripts --include=dev --legacy-peer-deps --no-audit --no-fund`, 120_000);

  // Recheck after the potentially slow install. Keep the original tree outside
  // the project, so it cannot enter a snapshot and is available for rollback.
  await run(`node -e '${inspect}
const stage = "${stage}";
const backup = stage + "-original";
if (!ready(stage) || stat(backup) || inspect() !== "${state}") throw new Error("Scaffold precondition changed");
const original = Boolean(stat(app));
if (original) fs.renameSync(app, backup);
try {
  fs.renameSync(stage, app);
} catch (error) {
  if (original && !stat(app)) fs.renameSync(backup, app);
  throw error;
}'`);
}
