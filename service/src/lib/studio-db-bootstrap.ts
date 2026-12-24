import type { Sandbox } from "e2b";

export const STUDIO_CANONICAL_DB_SOURCE = String.raw`/**
 * Canonical PGlite process singleton.
 *
 * The backend is a single Node process. Store the initialization promise on
 * globalThis so reloads and imported route modules share one runtime.
 */
import { PGlite } from "@electric-sql/pglite";

// ATOMS-MIGRATIONS-BEGIN
// Append-only pure SQL. Runtime code outside this region is platform-owned.
const MIGRATIONS: Record<string, string> = {
  "001_schema_version": \`
    CREATE TABLE IF NOT EXISTS _schema_version (
      version    TEXT PRIMARY KEY,
      applied_at BIGINT NOT NULL
    );
  \`,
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
  await migrationDb.exec(\`
    CREATE TABLE IF NOT EXISTS _schema_version (
      version    TEXT PRIMARY KEY,
      applied_at BIGINT NOT NULL
    );
  \`);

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
`.replaceAll("\\`", String.fromCharCode(96));

export type StudioSqlMigration = { key: string; sql: string };

/** Rebuild the platform-owned bootstrap while preserving validated pure SQL. */
export function renderStudioCanonicalDatabaseSource(additionalMigrations: readonly StudioSqlMigration[]): string {
  const migrations = new Map<string, string>();
  migrations.set(
    "001_schema_version",
    `
    CREATE TABLE IF NOT EXISTS _schema_version (
      version    TEXT PRIMARY KEY,
      applied_at BIGINT NOT NULL
    );
  `.trim()
  );
  for (const migration of additionalMigrations) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(migration.key)) throw new Error(`Invalid Studio migration key: ${migration.key}`);
    const sql = migration.sql.trim();
    if (!sql || sql.includes("${") || sql.includes("`") || !/\bCREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i.test(sql)) {
      throw new Error(`Studio migration ${migration.key} is not append-only pure SQL.`);
    }
    const prior = migrations.get(migration.key);
    if (prior && prior !== sql) throw new Error(`Studio migration key collision: ${migration.key}`);
    migrations.set(migration.key, sql);
  }
  const registry = [...migrations.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, sql]) => `  ${JSON.stringify(key)}: \`\n${sql}\n  \`,`)
    .join("\n");
  return STUDIO_CANONICAL_DB_SOURCE.replace(
    /const MIGRATIONS: Record<string, string> = \{[\s\S]*?\n\};\n\/\/ ATOMS-MIGRATIONS-END/,
    `const MIGRATIONS: Record<string, string> = {\n${registry}\n};\n// ATOMS-MIGRATIONS-END`
  );
}

export type StudioDatabaseBootstrapEvidence = {
  migrationsMarkers: boolean;
  globalSingleton: boolean;
  getDb: boolean;
  migrationRunner: boolean;
  canonicalInitializerCount: number;
  executableNewPGliteCount: number;
};

export function inspectStudioDatabaseBootstrap(source: string): StudioDatabaseBootstrapEvidence {
  const executableSource = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return {
    migrationsMarkers: source.includes("// ATOMS-MIGRATIONS-BEGIN") && source.includes("// ATOMS-MIGRATIONS-END"),
    globalSingleton: source.includes("globalThis as AtomsDatabaseGlobal"),
    getDb: /export\s+function\s+getDb\s*\(/.test(source),
    migrationRunner: /async\s+function\s+runMigrations\s*\(/.test(source),
    canonicalInitializerCount: (executableSource.match(/PGlite\.create\s*\(/g) ?? []).length,
    executableNewPGliteCount: (executableSource.match(/\bnew\s+PGlite\s*\(/g) ?? []).length,
  };
}

export function studioDatabaseBootstrapIsCanonical(evidence: StudioDatabaseBootstrapEvidence): boolean {
  return (
    evidence.migrationsMarkers &&
    evidence.globalSingleton &&
    evidence.getDb &&
    evidence.migrationRunner &&
    evidence.canonicalInitializerCount === 1 &&
    evidence.executableNewPGliteCount === 0
  );
}

/** Fresh-session preflight. It runs before Preview, sidecar, planner, or Impl. */
export async function ensureFreshStudioDatabaseBootstrap(
  sandbox: Pick<Sandbox, "files">,
  workDir = "/home/user/app"
): Promise<{ hydrated: boolean; evidence: StudioDatabaseBootstrapEvidence }> {
  const path = `${workDir}/backend/src/db.ts`;
  const existing = await sandbox.files.read(path).catch(() => "");
  const existingEvidence = inspectStudioDatabaseBootstrap(existing);
  if (studioDatabaseBootstrapIsCanonical(existingEvidence)) return { hydrated: false, evidence: existingEvidence };

  await sandbox.files.write(path, STUDIO_CANONICAL_DB_SOURCE);
  const written = await sandbox.files.read(path);
  const evidence = inspectStudioDatabaseBootstrap(written);
  if (!studioDatabaseBootstrapIsCanonical(evidence)) {
    throw new Error("Studio database bootstrap read-back did not satisfy the canonical singleton contract.");
  }
  return { hydrated: true, evidence };
}
