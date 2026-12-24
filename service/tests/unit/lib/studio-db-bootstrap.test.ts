import { describe, expect, it, vi } from "vitest";

import {
  ensureFreshStudioDatabaseBootstrap,
  inspectStudioDatabaseBootstrap,
  renderStudioCanonicalDatabaseSource,
  STUDIO_CANONICAL_DB_SOURCE,
  studioDatabaseBootstrapIsCanonical,
} from "@/lib/studio-db-bootstrap";

describe("fresh Studio database bootstrap", () => {
  it("detects the stale E2B template database initializer", () => {
    const evidence = inspectStudioDatabaseBootstrap(`
      import { PGlite } from "@electric-sql/pglite";
      const client = new PGlite("/home/user/app/pgdata");
      export const query = client.query.bind(client);
    `);
    expect(studioDatabaseBootstrapIsCanonical(evidence)).toBe(false);
    expect(evidence).toMatchObject({ migrationsMarkers: false, globalSingleton: false, canonicalInitializerCount: 0, executableNewPGliteCount: 1 });
  });

  it("hydrates stale fresh sandboxes and verifies the read-back before continuing", async () => {
    let source = "const client = new PGlite('/home/user/app/pgdata');";
    const files = {
      read: vi.fn(async () => source),
      write: vi.fn(async (_path: string, value: string | Uint8Array) => {
        source = String(value);
      }),
    };

    const result = await ensureFreshStudioDatabaseBootstrap({ files } as never);

    expect(result.hydrated).toBe(true);
    expect(studioDatabaseBootstrapIsCanonical(result.evidence)).toBe(true);
    expect(files.write).toHaveBeenCalledWith("/home/user/app/backend/src/db.ts", STUDIO_CANONICAL_DB_SOURCE);
    expect(files.read).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the sandbox does not persist the canonical source", async () => {
    const files = {
      read: vi.fn(async () => "const client = new PGlite('/home/user/app/pgdata');"),
      write: vi.fn(async () => undefined),
    };
    await expect(ensureFreshStudioDatabaseBootstrap({ files } as never)).rejects.toThrow("read-back did not satisfy");
  });

  it("does not rewrite an already canonical template", async () => {
    const files = { read: vi.fn(async () => STUDIO_CANONICAL_DB_SOURCE), write: vi.fn() };
    await expect(ensureFreshStudioDatabaseBootstrap({ files } as never)).resolves.toMatchObject({ hydrated: false });
    expect(files.write).not.toHaveBeenCalled();
  });

  it("renders executable TypeScript rather than escaped SQL template delimiters", () => {
    expect(STUDIO_CANONICAL_DB_SOURCE).toContain('"001_schema_version": `');
    expect(STUDIO_CANONICAL_DB_SOURCE).not.toContain("\\`");
  });

  it("rebuilds the canonical singleton while preserving validated append-only SQL", () => {
    const source = renderStudioCanonicalDatabaseSource([{ key: "002_interviews", sql: "CREATE TABLE IF NOT EXISTS interviews (id TEXT PRIMARY KEY);" }]);

    expect(studioDatabaseBootstrapIsCanonical(inspectStudioDatabaseBootstrap(source))).toBe(true);
    expect(source).toContain("CREATE TABLE IF NOT EXISTS interviews");
    expect(source.indexOf('"001_schema_version"')).toBeLessThan(source.indexOf('"002_interviews"'));
  });

  it("rejects executable or interpolated legacy migration content", () => {
    expect(() => renderStudioCanonicalDatabaseSource([{ key: "002_unsafe", sql: "CREATE TABLE IF NOT EXISTS notes (id TEXT); ${runCode()}" }])).toThrow(
      /not append-only pure SQL/
    );
  });
});
