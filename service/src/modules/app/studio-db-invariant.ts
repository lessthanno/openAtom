const MIGRATIONS_BEGIN = "// ATOMS-MIGRATIONS-BEGIN";
const MIGRATIONS_END = "// ATOMS-MIGRATIONS-END";

type MigrationEntry = { key: string; sql: string };

function migrationRegion(source: string): { before: string; body: string; after: string } | null {
  const begin = source.indexOf(MIGRATIONS_BEGIN);
  const end = source.indexOf(MIGRATIONS_END);
  if (begin < 0 || end <= begin || source.indexOf(MIGRATIONS_BEGIN, begin + MIGRATIONS_BEGIN.length) >= 0) return null;
  const bodyStart = begin + MIGRATIONS_BEGIN.length;
  return {
    before: source.slice(0, bodyStart),
    body: source.slice(bodyStart, end),
    after: source.slice(end),
  };
}

function parseMigrationEntries(body: string): { entries: MigrationEntry[]; issue?: string } {
  if (body.includes("${")) return { entries: [], issue: "MIGRATIONS must contain static SQL without template interpolation." };
  const registry = body.match(/^[\s\S]*?const\s+MIGRATIONS\s*:\s*Record<string,\s*string>\s*=\s*\{([\s\S]*)\};\s*$/);
  if (!registry) return { entries: [], issue: "The marked region must contain only the MIGRATIONS SQL registry." };

  const entries: MigrationEntry[] = [];
  const entryPattern = /"([A-Za-z0-9][A-Za-z0-9_-]*)"\s*:\s*`([\s\S]*?)`\s*,?/g;
  const residue = registry[1].replace(entryPattern, (_match, key: string, sql: string) => {
    entries.push({ key, sql: sql.trim() });
    return "";
  });
  if (residue.replace(/\/\/[^\n]*/g, "").trim()) {
    return { entries: [], issue: "MIGRATIONS accepts only quoted keys with static SQL template literals." };
  }
  const keys = entries.map((entry) => entry.key);
  if (new Set(keys).size !== keys.length) return { entries: [], issue: "MIGRATIONS keys must be unique." };
  if ([...keys].sort().some((key, index) => key !== keys[index])) return { entries: [], issue: "MIGRATIONS keys must remain lexicographically sorted." };
  if (entries.some((entry) => !/\bCREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i.test(entry.sql))) {
    return { entries: [], issue: "Every migration must be idempotent pure SQL containing CREATE TABLE IF NOT EXISTS." };
  }
  return { entries };
}

export function validateStudioDatabaseInvariant(args: { beforeSource?: string; afterSource?: string }): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!args.beforeSource || !args.afterSource) return { ok: false, issues: ["Canonical backend/src/db.ts must exist in both workspace snapshots."] };

  const before = migrationRegion(args.beforeSource);
  const after = migrationRegion(args.afterSource);
  if (!before || !after) return { ok: false, issues: ["backend/src/db.ts is missing the platform-owned MIGRATIONS boundary markers."] };
  if (before.before !== after.before || before.after !== after.after) {
    issues.push("backend/src/db.ts changed outside the append-only MIGRATIONS region.");
  }

  const beforeMigrations = parseMigrationEntries(before.body);
  const afterMigrations = parseMigrationEntries(after.body);
  if (beforeMigrations.issue) issues.push(`Before-snapshot database contract is invalid: ${beforeMigrations.issue}`);
  if (afterMigrations.issue) issues.push(afterMigrations.issue);
  if (!beforeMigrations.issue && !afterMigrations.issue) {
    const afterByKey = new Map(afterMigrations.entries.map((entry) => [entry.key, entry.sql]));
    for (const entry of beforeMigrations.entries) {
      if (afterByKey.get(entry.key) !== entry.sql) {
        issues.push(`Existing migration ${entry.key} was edited or removed; migrations are append-only.`);
      }
    }
  }

  const invariantChecks: Array<[RegExp, string]> = [
    [/globalThis\s+as\s+AtomsDatabaseGlobal/, "backend/src/db.ts must keep the process-global database holder."],
    [/export\s+function\s+getDb\s*\(/, "backend/src/db.ts must keep canonical getDb()."],
    [/PGlite\.create\s*\(\s*dataDir\s*\)/, "backend/src/db.ts must keep asynchronous canonical PGlite initialization."],
    [/async\s+function\s+runMigrations\s*\(/, "backend/src/db.ts must keep its canonical migration runner."],
    [/_schema_version/, "backend/src/db.ts must keep durable migration version tracking."],
  ];
  for (const [pattern, message] of invariantChecks) if (!pattern.test(args.afterSource)) issues.push(message);
  const executableSource = args.afterSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  if ((executableSource.match(/PGlite\.create\s*\(/g) ?? []).length !== 1 || /\bnew\s+PGlite\s*\(/.test(executableSource)) {
    issues.push("backend/src/db.ts must contain exactly one canonical PGlite.create() and no new PGlite() initializer.");
  }
  return { ok: issues.length === 0, issues };
}
