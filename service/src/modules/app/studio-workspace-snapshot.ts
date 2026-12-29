import type { WorkspaceSnapshot, WorkspaceSnapshotFile } from "@atoms-demo/harness";
import type { Sandbox } from "e2b";

const SNAPSHOT_MARKER = "ATOMS_WORKSPACE_SNAPSHOT=";
const SNAPSHOT_TIMEOUT_MS = 120_000;

/**
 * Capture a bounded, content-addressed manifest inside E2B. The manifest is
 * persisted with the build checkpoint; no sandbox-local temp directory is a
 * source of truth for resume or final file cards.
 */
export async function captureStudioWorkspaceSnapshot(sandbox: Sandbox, workDir: string): Promise<WorkspaceSnapshot> {
  const result = await sandbox.commands.run(snapshotCommand(workDir), {
    cwd: workDir,
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
    requestTimeoutMs: SNAPSHOT_TIMEOUT_MS,
  });
  if (result.exitCode !== 0) {
    throw new Error(`workspace snapshot command failed (${result.exitCode}): ${(result.stderr || result.stdout || "no evidence").slice(-1200)}`);
  }
  return parseStudioWorkspaceSnapshot(result.stdout || "");
}

export function parseStudioWorkspaceSnapshot(stdout: string): WorkspaceSnapshot {
  const marker = stdout
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith(SNAPSHOT_MARKER));
  if (!marker) throw new Error("workspace snapshot output is missing its result marker");

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(marker.slice(SNAPSHOT_MARKER.length), "base64").toString("utf8"));
  } catch {
    throw new Error("workspace snapshot output is not valid bounded JSON");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("workspace snapshot must be an object");
  const record = parsed as { id?: unknown; files?: unknown };
  if (typeof record.id !== "string" || !record.id.trim() || !Array.isArray(record.files)) {
    throw new Error("workspace snapshot is missing id or files");
  }
  const files = record.files.map(parseSnapshotFile).filter((file) => !isStudioGeneratedWorkspaceArtifact(file.path));
  if (files.length > 2_000) throw new Error("workspace snapshot exceeds the 2000-file limit");
  return {
    id: record.id,
    capturedAt: new Date().toISOString(),
    files,
  };
}

export function isStudioGeneratedWorkspaceArtifact(path: string): boolean {
  const normalized = path.replace(/^\.\//, "");
  return normalized.endsWith(".tsbuildinfo");
}

function parseSnapshotFile(value: unknown): WorkspaceSnapshotFile {
  if (!value || typeof value !== "object") throw new Error("workspace snapshot file must be an object");
  const file = value as { path?: unknown; digest?: unknown; size?: unknown; text?: unknown };
  if (
    typeof file.path !== "string" ||
    !file.path ||
    file.path.startsWith("/") ||
    file.path.includes("\\") ||
    file.path.split("/").includes("..") ||
    typeof file.digest !== "string" ||
    !file.digest ||
    !Number.isSafeInteger(file.size) ||
    Number(file.size) < 0 ||
    (file.text !== undefined && typeof file.text !== "string")
  ) {
    throw new Error("workspace snapshot contains an invalid file entry");
  }
  return {
    path: file.path,
    digest: file.digest,
    size: Number(file.size),
    ...(typeof file.text === "string" ? { text: file.text } : {}),
  };
}

function snapshotCommand(workDir: string): string {
  return `node <<'ATOMS_WORKSPACE_SNAPSHOT_SCRIPT'
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const root = ${JSON.stringify(workDir)};
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_TEXT_BYTES = 4 * 1024 * 1024;
const ignored = new Set(["node_modules", "dist", ".next", ".git", "pgdata", ".harness-runtime"]);
const textExtensions = new Set([".vue", ".svelte", ".css", ".html", ".js", ".jsx", ".json", ".md", ".mjs", ".cjs", ".sql", ".svg", ".ts", ".tsx", ".txt", ".yaml", ".yml"]);
const files = [];
let totalBytes = 0;
let totalTextBytes = 0;
function visit(directory) {
  const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (ignored.has(entry.name) || (entry.name.startsWith(".") && entry.name !== ".atoms-delivery.json")) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) { visit(absolute); continue; }
    if (!entry.isFile() || entry.name.endsWith(".tsbuildinfo")) continue;
    if (files.length >= MAX_FILES) throw new Error("workspace exceeds 2000 files");
    const bytes = fs.readFileSync(absolute);
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error("workspace exceeds 64 MiB snapshot budget");
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    const item = { path: relative, digest: crypto.createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
    const ext = path.extname(entry.name).toLowerCase();
    if (textExtensions.has(ext) && bytes.length <= MAX_TEXT_FILE_BYTES && totalTextBytes + bytes.length <= MAX_TOTAL_TEXT_BYTES && !bytes.includes(0)) {
      item.text = bytes.toString("utf8");
      totalTextBytes += bytes.length;
    }
    files.push(item);
  }
}
visit(root);
files.sort((a, b) => a.path.localeCompare(b.path));
const digest = crypto.createHash("sha256").update(JSON.stringify(files.map(({ path, digest, size }) => ({ path, digest, size })))).digest("hex");
const payload = Buffer.from(JSON.stringify({ id: "workspace:" + digest, files }), "utf8").toString("base64");
console.log(${JSON.stringify(SNAPSHOT_MARKER)} + payload);
ATOMS_WORKSPACE_SNAPSHOT_SCRIPT`;
}
