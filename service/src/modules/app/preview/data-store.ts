import type { PrismaService } from "@/infra/prisma/prisma.service";
import { createHash } from "node:crypto";

const MAX_BYTES = 8 * 1024 * 1024;

function checksum(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 18 || bytes.byteLength > MAX_BYTES ||
      bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 8) {
    throw new Error("Invalid preview backup.");
  }
  return createHash("sha256").update(bytes).digest("hex");
}

type BackupRow = {
  id: string;
  userId: string;
  payload: Uint8Array | null;
  sha256: string | null;
};

/** Only a real, owned project without a backup can return null. */
export async function readPreviewData(prisma: PrismaService, projectId: string, userId: string): Promise<Buffer | null> {
  try {
    const [row] = await prisma.$queryRaw<BackupRow[]>`
      SELECT b.id, b.userId, d.payload, d.sha256
      FROM build_sessions b LEFT JOIN preview_data d ON d.buildSessionId = b.id
      WHERE b.id = ${projectId} AND b.userId = ${userId} AND b.buildType = 'app'
    `;
    // The MySQL collation is case-insensitive. Compare identity exactly.
    if (!row || row.id !== projectId || row.userId !== userId) throw new Error();
    if (row.payload === null && row.sha256 === null) return null;
    if (!row.payload || checksum(row.payload) !== row.sha256) throw new Error();
    return Buffer.from(row.payload);
  } catch {
    throw new Error("Preview data could not be read safely.");
  }
}

export async function savePreviewData(
  prisma: PrismaService,
  projectId: string,
  userId: string,
  runtimeSessionId: string,
  bytes: Buffer
): Promise<void> {
  if (!runtimeSessionId) throw new Error("Missing preview runtime.");
  const digest = checksum(bytes);
  const payload = Buffer.from(bytes);
  try {
    await prisma.$transaction(async (tx) => {
      // Serialize with rebinds and project deletion until the blob is committed.
      const [row] = await tx.$queryRaw<{ id: string; userId: string; runtimeSessionId: string }[]>`
        SELECT id, userId, runtimeSessionId FROM build_sessions
        WHERE id = ${projectId} AND userId = ${userId} AND runtimeSessionId = ${runtimeSessionId}
          AND buildType = 'app' FOR UPDATE
      `;
      if (!row || row.id !== projectId || row.userId !== userId || row.runtimeSessionId !== runtimeSessionId) throw new Error();
      await tx.$executeRaw`
        INSERT INTO preview_data (buildSessionId, payload, sha256)
        VALUES (${projectId}, ${payload}, ${digest})
        ON DUPLICATE KEY UPDATE payload = VALUES(payload), sha256 = VALUES(sha256)
      `;
    });
  } catch {
    // Database driver diagnostics may contain raw parameters.
    throw new Error("Preview data could not be saved safely.");
  }
}
