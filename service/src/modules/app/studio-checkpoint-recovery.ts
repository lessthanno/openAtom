import { migrateLegacyLayout } from "@/lib/studio-scaffold-layout";
import { isLegacyNextWorkspace } from "./legacy-next";
import type { WorkspaceSnapshot, WorkspaceSnapshotFile } from "@atoms-demo/harness";
import { createHash } from "node:crypto";
import type { Sandbox } from "e2b";

import { inspectStudioDatabaseBootstrap, renderStudioCanonicalDatabaseSource, studioDatabaseBootstrapIsCanonical } from "@/lib/studio-db-bootstrap";
import { isLegacyOrangeScaffoldFingerprint, sourceContainsTransientScaffoldMarker } from "@/modules/app/studio-source-authority";

const MAX_FILES = 2_000;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const GENERATED_TEXTLESS_PATHS = new Set(["tsconfig.tsbuildinfo"]);

export type StudioCheckpointRecovery = {
  snapshot: WorkspaceSnapshot;
  files: StudioRestorableFile[];
  canonicalizedDatabase: boolean;
  droppedPaths: string[];
};

type StudioRestorableFile = WorkspaceSnapshotFile & { text: string };

function digest(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function validatePath(path: string): void {
  if (
    !path ||
    path.length > 512 ||
    path.split("/")[0] === "pgdata" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.split("/").some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error(`Studio checkpoint contains an unsafe path: ${JSON.stringify(path)}`);
  }
}

/** Strict validation for durable JSON before any path reaches E2B. */
export function validateStudioCheckpointSnapshot(value: unknown): WorkspaceSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Studio checkpoint afterSnapshot is not an object.");
  const record = value as { id?: unknown; capturedAt?: unknown; files?: unknown };
  if (typeof record.id !== "string" || !record.id.startsWith("workspace:") || !Array.isArray(record.files)) {
    throw new Error("Studio checkpoint afterSnapshot is missing its content-addressed id or files.");
  }
  if (record.files.length === 0 || record.files.length > MAX_FILES)
    throw new Error("Studio checkpoint afterSnapshot file count is outside the recovery limit.");

  const paths = new Set<string>();
  let totalBytes = 0;
  let totalTextBytes = 0;
  const files = record.files.map((candidate): WorkspaceSnapshotFile => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) throw new Error("Studio checkpoint contains an invalid file entry.");
    const file = candidate as { path?: unknown; digest?: unknown; size?: unknown; text?: unknown };
    if (typeof file.path !== "string") throw new Error("Studio checkpoint file path is missing.");
    validatePath(file.path);
    if (paths.has(file.path)) throw new Error(`Studio checkpoint contains duplicate path ${file.path}.`);
    paths.add(file.path);
    if (typeof file.digest !== "string" || !/^[a-f0-9]{64}$/.test(file.digest)) throw new Error(`Studio checkpoint digest is invalid for ${file.path}.`);
    if (!Number.isSafeInteger(file.size) || Number(file.size) < 0) throw new Error(`Studio checkpoint size is invalid for ${file.path}.`);
    const size = Number(file.size);
    totalBytes += size;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error("Studio checkpoint exceeds the 64 MiB recovery limit.");
    if (file.text !== undefined) {
      if (typeof file.text !== "string") throw new Error(`Studio checkpoint text is invalid for ${file.path}.`);
      const textSize = Buffer.byteLength(file.text, "utf8");
      totalTextBytes += textSize;
      if (textSize !== size || digest(file.text) !== file.digest) throw new Error(`Studio checkpoint text does not match size/digest for ${file.path}.`);
      if (totalTextBytes > MAX_TEXT_BYTES) throw new Error("Studio checkpoint exceeds the 4 MiB text recovery limit.");
    } else if (!GENERATED_TEXTLESS_PATHS.has(file.path)) {
      throw new Error(`Studio checkpoint cannot restore textless source file ${file.path}.`);
    }
    return { path: file.path, digest: file.digest, size, ...(typeof file.text === "string" ? { text: file.text } : {}) };
  });
  const expectedId =
    "workspace:" +
    createHash("sha256")
      .update(JSON.stringify(files.map(({ path, digest: fileDigest, size }) => ({ path, digest: fileDigest, size }))))
      .digest("hex");
  if (record.id !== expectedId) throw new Error("Studio checkpoint afterSnapshot id does not match its file manifest.");
  return { id: record.id, capturedAt: typeof record.capturedAt === "string" ? record.capturedAt : new Date(0).toISOString(), files };
}

function parseLegacyMigrations(source: string): Array<{ key: string; sql: string }> {
  if (source.includes("${")) throw new Error("Legacy Studio migrations contain template interpolation.");
  const registry = source.match(/const\s+MIGRATIONS\s*:\s*Record<string,\s*string>\s*=\s*\{([\s\S]*?)\n\};/);
  if (!registry) return [];
  const migrations: Array<{ key: string; sql: string }> = [];
  const entryPattern = /"([A-Za-z0-9][A-Za-z0-9_-]*)"\s*:\s*`([\s\S]*?)`\s*,?/g;
  const residue = registry[1].replace(entryPattern, (_match, key: string, sql: string) => {
    migrations.push({ key, sql: sql.trim() });
    return "";
  });
  if (residue.replace(/\/\/[^\n]*/g, "").trim()) throw new Error("Legacy Studio migration registry contains executable code.");
  return migrations;
}

function withText(path: string, text: string): StudioRestorableFile {
  return { path, text, size: Buffer.byteLength(text, "utf8"), digest: digest(text) };
}

/** Convert a validated legacy checkpoint into restorable source files. */
export function prepareStudioCheckpointRecovery(value: unknown): StudioCheckpointRecovery {
  const snapshot = validateStudioCheckpointSnapshot(value);
  const droppedPaths = snapshot.files.filter((file) => file.text === undefined).map((file) => file.path);
  const files = snapshot.files.filter((file): file is WorkspaceSnapshotFile & { text: string } => typeof file.text === "string");
  const legacy = isLegacyNextWorkspace(files);
  const dbPath = legacy ? "lib/db.ts" : "backend/src/db.ts";
  const dbIndex = files.findIndex((file) => file.path === dbPath);
  if (dbIndex < 0) throw new Error("Studio checkpoint recovery requires backend/src/db.ts.");
  // Validate the stored digests before migrating the exact stock wrapper.
  // The page, custom layouts and every other file still undergo marker checks.
  if (legacy) {
    const layout = files.findIndex((file) => file.path === "app/layout.tsx");
    if (layout >= 0) files[layout] = withText("app/layout.tsx", migrateLegacyLayout(files[layout].text));
  }
  let canonicalizedDatabase = false;
  if (!legacy && !studioDatabaseBootstrapIsCanonical(inspectStudioDatabaseBootstrap(files[dbIndex].text))) {
    const legacyMigrationSource = files.find((file) => file.path === "lib/migrations.ts" || file.path === "backend/src/migrations.ts")?.text ?? "";
    files[dbIndex] = withText(dbPath, renderStudioCanonicalDatabaseSource(parseLegacyMigrations(legacyMigrationSource)));
    const migrationIndex = files.findIndex((file) => file.path === "backend/src/migrations.ts");
    const migrationBridge = `export { runMigrations } from "./db.js";\n`;
    if (migrationIndex >= 0) files[migrationIndex] = withText("backend/src/migrations.ts", migrationBridge);
    canonicalizedDatabase = true;
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  const sourceText = files.map((file) => file.text).join("\n");
  if (sourceContainsTransientScaffoldMarker({ sourceText }) || isLegacyOrangeScaffoldFingerprint({ sourceText })) {
    throw new Error("Studio checkpoint cannot persist or restore a transient scaffold.");
  }
  return { snapshot, files, canonicalizedDatabase, droppedPaths };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export async function hydrateStudioCheckpointRecovery(
  sandbox: Pick<Sandbox, "commands" | "files">,
  recovery: StudioCheckpointRecovery,
  workDir = "/home/user/app"
): Promise<void> {
  const directories = [...new Set(recovery.files.map((file) => file.path.split("/").slice(0, -1).join("/")).filter(Boolean))].sort();
  if (directories.length > 0) {
    const mkdir = await sandbox.commands.run(`mkdir -p ${directories.map((directory) => shellQuote(`${workDir}/${directory}`)).join(" ")}`, {
      timeoutMs: 30_000,
      requestTimeoutMs: 40_000,
    });
    if (mkdir.exitCode !== 0) throw new Error(`Studio checkpoint directory hydration failed with exit ${mkdir.exitCode}.`);
  }
  for (const file of recovery.files) {
    const path = `${workDir}/${file.path}`;
    await sandbox.files.write(path, file.text!);
    const written = await sandbox.files.read(path);
    if (Buffer.byteLength(written, "utf8") !== file.size || digest(written) !== file.digest) {
      throw new Error(`Studio checkpoint read-back failed for ${file.path}.`);
    }
  }
}
