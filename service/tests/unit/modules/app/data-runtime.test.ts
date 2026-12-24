import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DATA_RESTORE_SOURCE, DATA_RUNTIME_SOURCE } from "@/modules/app/preview/data-runtime";

const run = promisify(execFile);
let root: string;
function script(raw: string) {
  return raw.replaceAll('"/tmp/', '"' + root + "/").replaceAll("/home/user/", root + "/");
}

beforeEach(async () => {
  root = await mkdtemp("/tmp/oa-db-");
  await mkdir(root + "/app");
  await mkdir(root + "/.atoms");
  await writeFile(root + "/preload.mjs", script(DATA_RUNTIME_SOURCE));
  await writeFile(root + "/restore.mjs", script(DATA_RESTORE_SOURCE));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function capture(init: string) {
  return run(process.execPath, ["--import", root + "/preload.mjs", "--input-type=module", "-e", init + `
    import { createConnection } from "node:net";
    import { setTimeout as delay } from "node:timers/promises";
    await delay(200);
    const client = createConnection("${root}/oa-preview-data.sock");
    client.write("dump\\n");
    for await (const chunk of client) process.stdout.write(chunk);
    const db = await globalThis.__atomsPgliteReady;
    await db.close?.();
  `], { cwd: root + "/app", env: { DATABASE_URL: "pglite://" + root + "/app/pgdata" }, timeout: 45000 });
}

it("preserves a previous backup if the running database cannot export", async () => {
  await writeFile(root + "/oa-preview-data.gz", "previous");
  const result = await capture(`globalThis.__atomsPgliteReady = Promise.resolve({
    dataDir: "${root}/app/pgdata", exec: async () => {}, runExclusive: fn => fn(),
    dumpDataDir() { throw new Error("private"); }
  });`);
  expect(result.stdout).toBe("ERR");
  expect(result.stderr).toBe("");
  expect(await readFile(root + "/oa-preview-data.gz", "utf8")).toBe("previous");
});

it("never replaces existing data even if a restore is requested", async () => {
  await mkdir(root + "/app/pgdata");
  await writeFile(root + "/app/pgdata/keep", "existing");
  await writeFile(root + "/oa-restore.gz", "invalid");
  await expect(run(process.execPath, [root + "/restore.mjs"])).rejects.toMatchObject({ code: 1, stderr: "" });
  expect(await readFile(root + "/app/pgdata/keep", "utf8")).toBe("existing");
});

// Set this to the installed scaffold's node_modules to exercise the actual WASM DB.
it.runIf(process.env.STUDIO_TEST_SCAFFOLD_MODULES)("restores a post-generation write into a clean directory", async () => {
  await symlink(process.env.STUDIO_TEST_SCAFFOLD_MODULES!, root + "/app/node_modules");
  const result = await capture(`
    import { PGlite } from "@electric-sql/pglite";
    globalThis.__atomsPgliteReady = PGlite.create("${root}/app/pgdata");
    const instance = await globalThis.__atomsPgliteReady;
    await instance.exec("CREATE TABLE _schema_version(id int); INSERT INTO _schema_version VALUES (1); CREATE TABLE sample(n int)");
    await instance.exec("INSERT INTO sample VALUES (17)");
  `);
  expect(result.stdout).toBe("OK");
  const bytes = await readFile(root + "/oa-preview-data.gz");
  await writeFile(root + "/oa-restore.gz", bytes);
  await rm(root + "/app/pgdata", { recursive: true });
  await run(process.execPath, [root + "/restore.mjs"], { cwd: root + "/app" });
  const check = await run(process.execPath, ["--input-type=module", "-e", `
    import { PGlite } from "@electric-sql/pglite";
    const db = await PGlite.create("${root}/app/pgdata");
    console.log((await db.query("SELECT n FROM sample")).rows[0].n);
    await db.close();
  `], { cwd: root + "/app" });
  expect(check.stdout.trim()).toBe("17");
}, 90000);
