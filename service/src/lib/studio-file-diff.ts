import type { Sandbox } from "e2b";
import { randomUUID } from "node:crypto";
import type { WebBuildFileDiff } from "@atoms-demo/harness";

export interface StudioFileDiffSnapshot {
  directory: string;
  workDir: string;
}

const SNAPSHOT_TIMEOUT_MS = 120_000;

function snapshotScript(workDir: string, snapshotDir: string): string {
  return (
    `node <<'ATOMS_SNAPSHOT'\n` +
    `const fs = require("node:fs");\n` +
    `const path = require("node:path");\n` +
    `const source = ${JSON.stringify(workDir)};\n` +
    `const target = ${JSON.stringify(snapshotDir)};\n` +
    `const excluded = new Set(["node_modules", "dist", ".next", ".git", "pgdata"]);\n` +
    `fs.rmSync(target, { recursive: true, force: true });\n` +
    `fs.mkdirSync(target, { recursive: true });\n` +
    `fs.cpSync(source, target, { recursive: true, filter(src) {\n` +
    `  const rel = path.relative(source, src);\n` +
    `  if (!rel) return true;\n` +
    `  const parts = rel.split(path.sep);\n` +
    `  return !parts.some((part) => excluded.has(part) || part.startsWith("."));\n` +
    `} });\n` +
    `ATOMS_SNAPSHOT`
  );
}

function diffScript(workDir: string, snapshotDir: string): string {
  return (
    `node <<'ATOMS_DIFF'\n` +
    `const fs = require("node:fs");\n` +
    `const path = require("node:path");\n` +
    `const cp = require("node:child_process");\n` +
    `const before = ${JSON.stringify(snapshotDir)};\n` +
    `const after = ${JSON.stringify(workDir)};\n` +
    `const excluded = new Set(["node_modules", "dist", ".next", ".git", "pgdata"]);\n` +
    `function files(root) {\n` +
    `  const found = new Set();\n` +
    `  function visit(dir) {\n` +
    `    if (!fs.existsSync(dir)) return;\n` +
    `    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {\n` +
    `      if (excluded.has(entry.name) || entry.name.startsWith(".")) continue;\n` +
    `      const absolute = path.join(dir, entry.name);\n` +
    `      if (entry.isDirectory()) visit(absolute); else if (entry.isFile()) found.add(path.relative(root, absolute));\n` +
    `    }\n` +
    `  }\n` +
    `  visit(root); return found;\n` +
    `}\n` +
    `function lineCount(file) {\n` +
    `  const value = fs.readFileSync(file, "utf8");\n` +
    `  if (!value) return 0;\n` +
    `  return value.split(/\\r?\\n/).length - (value.endsWith("\\n") ? 1 : 0);\n` +
    `}\n` +
    `const paths = [...new Set([...files(before), ...files(after)])].sort();\n` +
    `const result = [];\n` +
    `for (const rel of paths) {\n` +
    `  const oldFile = path.join(before, rel); const newFile = path.join(after, rel);\n` +
    `  const hasOld = fs.existsSync(oldFile); const hasNew = fs.existsSync(newFile);\n` +
    `  if (hasOld && hasNew && fs.readFileSync(oldFile).equals(fs.readFileSync(newFile))) continue;\n` +
    `  let additions = 0; let deletions = 0;\n` +
    `  if (!hasOld) additions = lineCount(newFile);\n` +
    `  else if (!hasNew) deletions = lineCount(oldFile);\n` +
    `  else {\n` +
    `    try {\n` +
    `      cp.execFileSync("git", ["diff", "--no-index", "--numstat", "--", oldFile, newFile], { encoding: "utf8" });\n` +
    `    } catch (error) {\n` +
    `      const output = String(error.stdout || "").trim();\n` +
    `      const fields = output.split(/\\s+/);\n` +
    `      additions = Number.parseInt(fields[0], 10) || 0; deletions = Number.parseInt(fields[1], 10) || 0;\n` +
    `    }\n` +
    `  }\n` +
    `  result.push({ path: rel.replaceAll(path.sep, "/"), action: !hasOld ? "Added" : !hasNew ? "Deleted" : "Edited", additions, deletions });\n` +
    `}\n` +
    `console.log("ATOMS_FILE_DIFF=" + JSON.stringify(result));\n` +
    `fs.rmSync(before, { recursive: true, force: true });\n` +
    `ATOMS_DIFF`
  );
}

export async function startStudioFileDiffSnapshot(sandbox: Sandbox, workDir: string): Promise<StudioFileDiffSnapshot> {
  const directory = `/tmp/atoms-turn-diff-${randomUUID()}`;
  await sandbox.commands.run(snapshotScript(workDir, directory), {
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
    requestTimeoutMs: SNAPSHOT_TIMEOUT_MS,
  });
  return { directory, workDir };
}

export function parseStudioFileDiffOutput(stdout: string): WebBuildFileDiff[] {
  const marker = stdout.split("\n").find((line) => line.startsWith("ATOMS_FILE_DIFF="));
  if (!marker) return [];
  try {
    const parsed = JSON.parse(marker.slice("ATOMS_FILE_DIFF=".length)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is WebBuildFileDiff =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as WebBuildFileDiff).path === "string" &&
        ((item as WebBuildFileDiff).action === "Added" || (item as WebBuildFileDiff).action === "Edited" || (item as WebBuildFileDiff).action === "Deleted") &&
        Number.isFinite((item as WebBuildFileDiff).additions) &&
        Number.isFinite((item as WebBuildFileDiff).deletions)
    );
  } catch {
    return [];
  }
}

export async function completeStudioFileDiffSnapshot(sandbox: Sandbox, snapshot: StudioFileDiffSnapshot): Promise<WebBuildFileDiff[]> {
  const result = await sandbox.commands.run(diffScript(snapshot.workDir, snapshot.directory), {
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
    requestTimeoutMs: SNAPSHOT_TIMEOUT_MS,
  });
  return parseStudioFileDiffOutput(result.stdout || "");
}
