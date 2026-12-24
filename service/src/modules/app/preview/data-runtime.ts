// These scripts run only in the preview VM. Keep the database and its dumps
// outside Studio's source archive, code viewer and model tool responses.
export const DATA_RUNTIME_SOURCE = String.raw`import net from "node:net";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

const dir = "/home/user/app/pgdata";
const address = "/tmp/oa-preview-data.sock";
const output = "/tmp/oa-preview-data.gz";
let busy = false;

async function dump() {
  if (busy) throw new Error();
  busy = true;
  const tmp = output + "." + randomUUID();
  try {
    const db = await globalThis.__atomsPgliteReady;
    if (!db || db.dataDir !== dir || db.closed) throw new Error();
    // Flush pending PostgreSQL writes, then hold the query mutex during export.
    await db.exec("CHECKPOINT");
    const file = await db.runExclusive(() => db.dumpDataDir("gzip"));
    if (!file.size || file.size > 8 * 1024 * 1024) throw new Error();
    await fs.writeFile(tmp, new Uint8Array(await file.arrayBuffer()), { flag: "wx", mode: 0o600 });
    await fs.rename(tmp, output);
  } finally {
    busy = false;
    await fs.unlink(tmp).catch(() => {});
  }
}

async function listen() {
  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    client.on("error", () => {});
    client.setTimeout(30000, () => client.destroy());
    let request = "";
    client.setEncoding("utf8");
    client.on("data", function read(chunk) {
      request += chunk;
      if (request.length > 5) return client.destroy();
      if (!request.includes("\n")) return;
      client.off("data", read);
      if (request !== "dump\n") return client.end("ERR");
      void dump().then(() => client.end("OK"), () => client.end("ERR"));
    });
  });
  server.on("error", () => server.close());
  await fs.unlink(address).catch(() => {});
  server.listen(address, () => void fs.chmod(address, 0o600).catch(() => server.close()));
  server.unref();
}

// tsx watch may preload this module in the supervisor as well. Only the
// actual app process owns a PGlite connection. Probe copies use another dir.
if (process.env.DATABASE_URL === "pglite://" + dir) {
  const timer = setInterval(() => {
    if (!globalThis.__atomsPgliteReady) return;
    clearInterval(timer);
    void listen().catch(() => {});
  }, 50);
  timer.unref();
}
`;

export const DATA_RESTORE_SOURCE = String.raw`import fs from "node:fs/promises";
import { createRequire } from "node:module";

const target = "/home/user/app/pgdata";
const input = "/tmp/oa-restore.gz";
let stage;
let db;
async function assertAbsent() {
  const existing = await fs.lstat(target).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (existing) throw new Error();
}
try {
  await assertAbsent();
  const stat = await fs.lstat(input);
  if (!stat.isFile() || !stat.size || stat.size > 8 * 1024 * 1024) throw new Error();
  const bytes = await fs.readFile(input);
  if (bytes[0] !== 31 || bytes[1] !== 139) throw new Error();
  const { PGlite } = createRequire("/home/user/app/package.json")("@electric-sql/pglite");
  stage = await fs.mkdtemp("/home/user/.atoms/restore-");
  db = await PGlite.create({ dataDir: stage, loadDataDir: new Blob([bytes], { type: "application/x-gzip" }) });
  // PGlite can initialize a fresh database for an incomplete archive.
  // Only a previously migrated Studio database may become the live one.
  const result = await db.query("SELECT 1 FROM public._schema_version LIMIT 1");
  if (!result.rows.length) throw new Error();
  await db.close();
  db = undefined;
  await assertAbsent();
  await fs.rename(stage, target);
  stage = undefined;
} catch {
  process.exitCode = 1;
} finally {
  if (db) await db.close().catch(() => {});
  if (stage) await fs.rm(stage, { force: true, recursive: true }).catch(() => {});
  await fs.unlink(input).catch(() => {});
}
`;
