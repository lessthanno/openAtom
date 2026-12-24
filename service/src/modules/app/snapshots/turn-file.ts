import { createHash } from "node:crypto";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { AuthUser } from "@/common/guards/auth.guard";
import type { PrismaService } from "@/infra/prisma/prisma.service";
import type { StudioBuildCheckpoint, WorkspaceSnapshot } from "@atoms-demo/harness";
import { readableSourcePath, readableSourceText, validSourcePath } from "./source-policy";

function unavailable(): never {
  throw new NotFoundException({ code: "TURN_FILE_UNAVAILABLE", message: "The saved file contents are unavailable for this turn." });
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

// A missing entry means absent only in a verified, complete manifest. Other
// files can legitimately lack text (binary assets, snapshot text budget).
function readFile(snapshot: WorkspaceSnapshot | undefined, expected: string | undefined, path: string): string | null {
  if (!snapshot || !Array.isArray(snapshot.files) || snapshot.files.length > 2000 || snapshot.id !== expected) unavailable();
  const paths = new Set<string>();
  const manifest = snapshot.files.map(file => {
    if (!file || !validSourcePath(file.path) || paths.has(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 ||
        typeof file.digest !== "string" || !/^[a-f0-9]{64}$/.test(file.digest)) unavailable();
    paths.add(file.path);
    return { path: file.path, digest: file.digest, size: file.size };
  });
  if (snapshot.id !== "workspace:" + digest(JSON.stringify(manifest))) unavailable();
  const file = snapshot.files.find(item => item.path === path);
  if (!file) return null;
  if (typeof file.text !== "string" || file.size > 256 * 1024 || Buffer.byteLength(file.text) !== file.size ||
      digest(file.text) !== file.digest || !readableSourceText(file.text)) unavailable();
  return file.text;
}

export async function turnFile(db: Pick<PrismaService, "studioBuildExecution">, user: AuthUser, id: string, turnId: string, path: string) {
  if (![id, turnId].every(value => typeof value === "string" && /^[\w-]{1,128}$/.test(value)) ||
      id.length + turnId.length + 8 > 191 || !validSourcePath(path)) {
    throw new BadRequestException({ code: "INVALID_TURN_FILE", message: "Provide a session, turn and relative source path." });
  }
  if (!user?.id || !readableSourcePath(path)) unavailable();
  const executionId = "studio:" + id + ":" + turnId;
  const row = await db.studioBuildExecution.findFirst({
    where: { executionId, buildSessionId: id, buildSession: { userId: user.id, buildType: "app" } },
    select: { checkpoint: true },
  });
  // Read exactly one durable revision, including during verification. A
  // later workspace or a previous turn is never a substitute for either side.
  const saved = row?.checkpoint as unknown as StudioBuildCheckpoint | null;
  if (!saved || saved.executionId !== executionId) unavailable();
  const before = readFile(saved.beforeSnapshot, saved.beforeSnapshotId, path);
  const after = readFile(saved.afterSnapshot, saved.afterSnapshotId, path);
  if (before === null && after === null) unavailable();
  return { before, after };
}
