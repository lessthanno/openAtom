/**
 * Canonical PGlite process singleton.
 *
 * The backend is a single Node process. Store the initialization promise on
 * globalThis so reloads and imported route modules share one runtime.
 */
import { PGlite } from "@electric-sql/pglite";

// ATOMS-MIGRATIONS-BEGIN
// Append-only pure SQL. Runtime code outside this region is platform-owned.
const MIGRATIONS: Record<string, string> = {
  "001_schema_version": `
    CREATE TABLE IF NOT EXISTS _schema_version (
      version    TEXT PRIMARY KEY,
      applied_at BIGINT NOT NULL
    );
  `,
};
// ATOMS-MIGRATIONS-END

type AtomsDatabaseGlobal = typeof globalThis & {
  __atomsPgliteReady?: Promise<PGlite>;
};

const databaseGlobal = globalThis as AtomsDatabaseGlobal;

export function getDb(): Promise<PGlite> {
  if (databaseGlobal.__atomsPgliteReady) return databaseGlobal.__atomsPgliteReady;
  const ready = (async () => {
    const dataDir = (process.env.DATABASE_URL ?? "pglite:///home/user/app/pgdata").replace(/^pglite:\/\//, "");
    const db = await PGlite.create(dataDir);
    await runMigrations(db);
    return db;
  })();
  databaseGlobal.__atomsPgliteReady = ready;
  void ready.catch(() => {
    if (databaseGlobal.__atomsPgliteReady === ready) delete databaseGlobal.__atomsPgliteReady;
  });
  return ready;
}

export async function query<T extends Record<string, unknown> = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<{ rows: T[] }> {
  return (await getDb()).query<T>(sql, params);
}

export async function exec(sql: string): Promise<void> {
  await (await getDb()).exec(sql);
}

export async function runMigrations(db?: PGlite): Promise<void> {
  const migrationDb = db ?? (await getDb());
  await migrationDb.exec(`
    CREATE TABLE IF NOT EXISTS _schema_version (
      version    TEXT PRIMARY KEY,
      applied_at BIGINT NOT NULL
    );
  `);

  const applied = new Set(
    (await migrationDb.query<{ version: string }>("SELECT version FROM _schema_version")).rows.map((row) => row.version)
  );
  for (const [name, sql] of Object.entries(MIGRATIONS).sort()) {
    if (applied.has(name)) continue;
    await migrationDb.transaction(async (transaction) => {
      await transaction.exec(sql);
      await transaction.query("INSERT INTO _schema_version (version, applied_at) VALUES ($1, $2)", [name, Date.now()]);
    });
  }
}
