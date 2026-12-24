import type { PrismaService } from "@/infra/prisma/prisma.service";
import { createHash } from "node:crypto";
import { getRuntimeRedis } from "./runtime-redis";

const MAX_ENCODED_SIZE = 32_768;


// Only accept the baseline 384x240 canvas JPEG. Reject URLs, embedded
// metadata, extra trailing data and unbounded image dimensions.
export function projectCoverJpeg(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_ENCODED_SIZE || !value.startsWith("/9j/")) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
  let frame = false;
  let colorProfile: [number, number] | undefined;
  for (let pos = 2; pos + 4 <= bytes.length;) {
    const marker = bytes[pos + 1];
    const size = bytes.readUInt16BE(pos + 2);
    if (bytes[pos] !== 0xff || size < 2 || pos + size + 2 > bytes.length) return null;
    if (marker === 0xe0) {
      if (pos !== 2 || size !== 16 || bytes.toString("ascii", pos + 4, pos + 9) !== "JFIF\0") return null;
    } else if (marker === 0xe2) {
      // Chromium can emit a single sRGB profile. Remove it before caching.
      if (colorProfile || frame || size < 16 || bytes.toString("ascii", pos + 4, pos + 16) !== "ICC_PROFILE\0") return null;
      colorProfile = [pos, pos + size + 2];
    } else if (marker === 0xc0) {
      if (frame || size !== 17 || bytes[pos + 4] !== 8 || bytes.readUInt16BE(pos + 5) !== 240 || bytes.readUInt16BE(pos + 7) !== 384) return null;
      frame = true;
    } else if (marker === 0xda) {
      if (!frame || size !== 12 || pos + size + 4 >= bytes.length) return null;
      // Baseline scan data permits only escaped FF or restart markers.
      for (let i = pos + size + 2; i < bytes.length - 2; i++) {
        if (bytes[i] !== 0xff) continue;
        const next = bytes[++i];
        if (next !== 0 && (next < 0xd0 || next > 0xd7)) return null;
      }
      return colorProfile
        ? Buffer.concat([bytes.subarray(0, colorProfile[0]), bytes.subarray(colorProfile[1])]).toString("base64")
        : value;
    } else if (marker !== 0xdb && marker !== 0xc4 && marker !== 0xdd) return null;
    pos += size + 2;
  }
  return null;
}

function key(userId: string, sid: string, snapshotId: string) {
  const identity = createHash("sha256").update(JSON.stringify([userId, sid, snapshotId])).digest("hex");
  return "atoms:cover:v1:" + identity;
}

// Nested writes enforce ownership and never select the snapshot archive.
// Deleting the parent project cascades through its snapshots to these rows.
export async function saveProjectCover(
  db: Pick<PrismaService, "appSnapshot">, userId: string, sid: string, snapshotId: string,
  image: unknown, missingOnly = false
) {
  const jpeg = projectCoverJpeg(image);
  if (!jpeg || !userId || !sid || !snapshotId) return;
  const data = { jpeg: new Uint8Array(Buffer.from(jpeg, "base64")) };
  await db.appSnapshot.update({
    where: { id: snapshotId, buildSessionId: sid, buildSession: { userId }, note: { startsWith: "draft @" } },
    data: { cover: missingOnly ? { create: data } : { upsert: { create: data, update: data } } },
    select: { id: true },
  });
}

type CoverSession = { id: string; appSnapshots?: { id: string; cover?: { jpeg: Uint8Array } | null }[] };

export async function projectCovers(userId: string, sessions: CoverSession[]) {
  const result = new Map<string, string>();
  // Older installs stored only a temporary preview. Keep displaying that
  // until a normal editor visit supplies a fresh, durable screenshot.
  const targets = sessions.flatMap(({ id, appSnapshots }) => {
    const snapshot = appSnapshots?.[0];
    if (!snapshot) return [];
    const bytes = snapshot.cover?.jpeg;
    const jpeg = bytes && projectCoverJpeg(Buffer.from(bytes).toString("base64"));
    if (!jpeg) return [{ id, key: key(userId, id, snapshot.id) }];
    result.set(id, "data:image/jpeg;base64," + jpeg);
    return [];
  });
  if (!targets.length) return result;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const cached = await Promise.race([
      getRuntimeRedis().mget(...targets.map(entry => entry.key)),
      new Promise<[]>(resolve => { timer = setTimeout(() => resolve([]), 350); }),
    ]);
    cached.forEach((value, i) => {
      const image = projectCoverJpeg(value);
      if (image) result.set(targets[i].id, "data:image/jpeg;base64," + image);
    });
  } catch {
    // Covers are optional, including on Redis eviction or outages.
  } finally {
    clearTimeout(timer);
  }
  return result;
}

// Reserve a single attempt across concurrent tabs and status polls. Expiry
// also rate-limits failures without keeping an in-process list of projects.
export async function claimMissingCover(userId: string, sid: string, snapshotId: string) {
  const redis = getRuntimeRedis();
  const id = key(userId, sid, snapshotId);
  // A legacy Redis thumbnail is not proof that a permanent image exists.
  return (await redis.set(id + ":capture", "1", "EX", 60, "NX")) === "OK";
}
