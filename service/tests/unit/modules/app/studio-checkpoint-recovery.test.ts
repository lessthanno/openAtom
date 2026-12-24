import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { inspectStudioDatabaseBootstrap, studioDatabaseBootstrapIsCanonical } from "@/lib/studio-db-bootstrap";
import { hydrateStudioCheckpointRecovery, prepareStudioCheckpointRecovery, validateStudioCheckpointSnapshot } from "@/modules/app/studio-checkpoint-recovery";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function snapshot(overrides: Record<string, unknown> = {}) {
  const texts = {
    "backend/src/db.ts": `import { PGlite } from "@electric-sql/pglite"; const db = new PGlite("pgdata"); export const query = db.query.bind(db);`,
    "lib/migrations.ts": `const MIGRATIONS: Record<string, string> = {\n  "002_notes": \`CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);\`,\n};`,
    "package.json": `{ "scripts": { "dev": "node scripts/dev.mjs" } }`,
  };
  const files = Object.entries(texts).map(([path, text]) => ({ path, text, size: Buffer.byteLength(text), digest: sha256(text) }));
  files.push({ path: "tsconfig.tsbuildinfo", size: 10, digest: sha256("0123456789") } as never);
  const id = "workspace:" + sha256(JSON.stringify(files.map(({ path, digest, size }) => ({ path, digest, size }))));
  return { id, capturedAt: "2026-08-15T00:00:00.000Z", files, ...overrides };
}

describe("Studio checkpoint source recovery", () => {
  it("validates content addressing and converts legacy PGlite while preserving pure SQL", () => {
    const recovery = prepareStudioCheckpointRecovery(snapshot());
    const db = recovery.files.find((file) => file.path === "backend/src/db.ts")?.text ?? "";

    expect(recovery.canonicalizedDatabase).toBe(true);
    expect(recovery.droppedPaths).toEqual(["tsconfig.tsbuildinfo"]);
    expect(db).toContain("CREATE TABLE IF NOT EXISTS notes");
    expect(studioDatabaseBootstrapIsCanonical(inspectStudioDatabaseBootstrap(db))).toBe(true);
    expect(recovery.files.find((file) => file.path === "lib/migrations.ts")?.text).toContain("CREATE TABLE IF NOT EXISTS notes");
  });

  it("rejects unsafe paths before hydration", () => {
    const value = snapshot();
    value.files[0].path = "../secrets";
    expect(() => validateStudioCheckpointSnapshot(value)).toThrow(/unsafe path/);
  });

  it("rejects mismatched text size or digest", () => {
    const value = snapshot();
    value.files[0].text += "tampered";
    expect(() => validateStudioCheckpointSnapshot(value)).toThrow(/does not match size\/digest/);
  });

  it("rejects a checkpoint whose source still carries the transient scaffold marker", () => {
    const texts = {
      "frontend/src/App.tsx": `// ATOMS_TRANSIENT_SCAFFOLD_V1\nexport default function App() { return <main data-atoms-transient-scaffold="v1">Preparing</main>; }`,
      "backend/src/db.ts": `import { PGlite } from "@electric-sql/pglite"; const db = new PGlite("pgdata"); export const query = db.query.bind(db);`,
    };
    const files = Object.entries(texts).map(([path, text]) => ({ path, text, size: Buffer.byteLength(text), digest: sha256(text) }));
    const id = "workspace:" + sha256(JSON.stringify(files.map(({ path, digest, size }) => ({ path, digest, size }))));
    expect(() => prepareStudioCheckpointRecovery({ id, capturedAt: "2026-08-15T00:00:00.000Z", files })).toThrow(/transient scaffold/);
  });

  it("rejects a manifest whose content-addressed id was forged", () => {
    expect(() => validateStudioCheckpointSnapshot(snapshot({ id: `workspace:${"0".repeat(64)}` }))).toThrow(/id does not match/);
  });

  it("hydrates only validated text files under the bounded work directory", async () => {
    const recovery = prepareStudioCheckpointRecovery(snapshot());
    const commands = { run: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }) };
    const written = new Map<string, string>();
    const files = {
      write: vi.fn(async (path: string, text: string) => {
        written.set(path, text);
      }),
      read: vi.fn(async (path: string) => written.get(path) ?? ""),
    };

    await hydrateStudioCheckpointRecovery({ commands, files } as never, recovery);

    expect(commands.run).toHaveBeenCalledWith(expect.stringContaining("/home/user/app/backend"), expect.any(Object));
    expect(files.write).toHaveBeenCalledTimes(3);
    expect(files.read).toHaveBeenCalledTimes(3);
    expect(files.write).not.toHaveBeenCalledWith(expect.stringContaining("tsconfig.tsbuildinfo"), expect.anything());
  });

  it("fails closed when E2B does not persist the validated bytes", async () => {
    const recovery = prepareStudioCheckpointRecovery(snapshot());
    const commands = { run: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }) };
    const files = { write: vi.fn().mockResolvedValue(undefined), read: vi.fn().mockResolvedValue("tampered") };

    await expect(hydrateStudioCheckpointRecovery({ commands, files } as never, recovery)).rejects.toThrow(/read-back failed/);
  });
});

it("recovers a legacy Next app with a localized starter wrapper but never promotes a placeholder page", () => {
  const checkpoint = (page: string) => {
    const files = Object.entries({
      "package.json": JSON.stringify({ dependencies: { next: "16.2.6" } }),
      "lib/db.ts": "export function getDb() {}",
      "app/layout.tsx": 'export const metadata = { title: "AI App" }; export default function RootLayout({children}) { return <html lang="zh-CN" suppressHydrationWarning data-atoms-transient-scaffold="v1"><body>{children}</body></html> }',
      "app/page.tsx": page,
    }).map(([path, text]) => ({ path, text, size: Buffer.byteLength(text), digest: sha256(text) }));
    return { files, id: "workspace:" + sha256(JSON.stringify(files.map(({ path, digest, size }) => ({ path, digest, size })))) };
  };
  const original = checkpoint("export default function Page() { return <main>Ledger</main> }");
  const restored = prepareStudioCheckpointRecovery(original);
  expect(restored.files.find(f => f.path === "app/layout.tsx")?.text).toContain('lang="zh-CN" suppressHydrationWarning>');
  expect(original.files[2].text).toContain("data-atoms-transient-scaffold");
  expect(restored.files.find(f => f.path === "lib/db.ts")?.text).toBe(original.files[1].text);
  expect(() => prepareStudioCheckpointRecovery(checkpoint("ATOMS_TRANSIENT_SCAFFOLD_V1"))).toThrow(/transient scaffold/);
});
