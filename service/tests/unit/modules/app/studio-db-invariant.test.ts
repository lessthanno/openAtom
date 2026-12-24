import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { validateStudioDatabaseInvariant } from "@/modules/app/studio-db-invariant";

const canonical = readFileSync(resolve(process.cwd(), "../platform/e2b-sandbox/webapp-scaffold/backend/src/db.ts"), "utf8");

describe("Studio database source invariant", () => {
  it("accepts an append-only static SQL migration", () => {
    const changed = canonical.replace(
      "};\n// ATOMS-MIGRATIONS-END",
      '  "002_notes": `CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);`,\n};\n// ATOMS-MIGRATIONS-END'
    );
    expect(validateStudioDatabaseInvariant({ beforeSource: canonical, afterSource: changed })).toEqual({ ok: true, issues: [] });
  });

  it("rejects replacing the canonical singleton even when generated routes still import a data helper", () => {
    const overwritten = `import { PGlite } from "@electric-sql/pglite";\nconst db = new PGlite("pgdata");\nexport const query = db.query.bind(db);`;
    const result = validateStudioDatabaseInvariant({ beforeSource: canonical, afterSource: overwritten });
    expect(result.ok).toBe(false);
    expect(result.issues).toContain("backend/src/db.ts is missing the platform-owned MIGRATIONS boundary markers.");
  });

  it("rejects executable interpolation and edits outside the migrations region", () => {
    const interpolated = canonical
      .replace("Canonical PGlite process singleton", "Generated database wrapper")
      .replace("};\n// ATOMS-MIGRATIONS-END", '  "002_bad": `CREATE TABLE IF NOT EXISTS notes (${danger});`,\n};\n// ATOMS-MIGRATIONS-END');
    const result = validateStudioDatabaseInvariant({ beforeSource: canonical, afterSource: interpolated });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        "backend/src/db.ts changed outside the append-only MIGRATIONS region.",
        "MIGRATIONS must contain static SQL without template interpolation.",
      ])
    );
  });
});
