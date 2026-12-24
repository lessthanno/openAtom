import { NotFoundException } from "@nestjs/common";
import { isUtf8 } from "node:buffer";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import type { AuthUser } from "@/common/guards/auth.guard";
import type { PrismaService } from "@/infra/prisma/prisma.service";
import { readableSourcePath, readableSourceText } from "./source-policy";

const unpack = promisify(gunzip);
const pack = promisify(gzip);
const MiB = 1024 * 1024;
const block = 512;

function unavailable(): never {
  throw new NotFoundException({ code: "SOURCE_EXPORT_UNAVAILABLE", message: "No downloadable draft source is available." });
}

function checksum(header: Buffer) {
  return header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
}

function field(bytes: Buffer): string {
  const end = bytes.indexOf(0);
  const raw = end < 0 ? bytes : bytes.subarray(0, end);
  if (!isUtf8(raw)) unavailable();
  return raw.toString();
}

function octal(bytes: Buffer) {
  const value = field(bytes).trim();
  if (!/^[0-7]+$/.test(value)) unavailable();
  return parseInt(value, 8);
}

// Always write fresh regular-file headers. Do not propagate owner, links,
// extended headers, padding or other bytes from the untrusted input archive.
function headerFor(name: string, size: number) {
  const header = Buffer.alloc(block);
  if (Buffer.byteLength(name) > 100) {
    const split = name.lastIndexOf("/");
    if (Buffer.byteLength(name.slice(0, split)) > 155 || Buffer.byteLength(name.slice(split + 1)) > 100) unavailable();
    header.write(name.slice(0, split), 345);
    name = name.slice(split + 1);
  }
  header.write(name, 0);
  header.write("0000644\0" + "0000000\0".repeat(2), 100);
  header.write(size.toString(8).padStart(11, "0"), 124);
  header.write("00000000000", 136);
  header[156] = 48;
  header.write("ustar\0" + "00", 257);
  header.write(checksum(header).toString(8).padStart(6, "0") + "\0 ", 148);
  return header;
}

// The writer in save-source.ts uses GNU tar with a single app/ root.
// Parse bounded blocks in memory. Unsupported extensions fail closed.
function filterTar(tar: Buffer): Buffer {
  const output: Buffer[] = [];
  const seen = new Set<string>();
  let total = 0;
  let longName: string | undefined;
  let offset = 0;
  for (let entry = 0; entry < 4000 && offset + block <= tar.length; entry++) {
    const header = tar.subarray(offset, offset + block);
    if (header.every(byte => byte === 0)) {
      if (!output.length || longName || offset + 2 * block > tar.length) unavailable();
      output.push(Buffer.alloc(2 * block));
      return Buffer.concat(output);
    }
    if (checksum(header) !== octal(header.subarray(148, 156))) unavailable();
    const size = octal(header.subarray(124, 136));
    offset += block;
    if (offset + size > tar.length) unavailable();
    const body = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / block) * block;
    const type = header[156];
    if (type === 76) { // GNU long filename
      if (longName || !size || size > 1024) unavailable();
      longName = field(body);
      continue;
    }
    const prefix = header[262] === 0 ? field(header.subarray(345, 500)) : "";
    const name = longName ?? (prefix ? prefix + "/" : "") + field(header.subarray(0, 100));
    longName = undefined;
    if (type === 53 || type === 49 || type === 50) continue; // directories and links
    if (type !== 0 && type !== 48) unavailable();
    if (!name.startsWith("app/") || size > MiB || !readableSourcePath(name.slice(4))) continue;
    if (!isUtf8(body) || !readableSourceText(body.toString())) continue;
    const key = name.normalize("NFC").toLowerCase();
    total += size;
    if (seen.has(key) || total > 12 * MiB) unavailable();
    seen.add(key);
    output.push(headerFor(name, size), body, Buffer.alloc((block - size % block) % block));
  }
  return unavailable();
}

export async function exportSource(db: Pick<PrismaService, "appSnapshot">, user: AuthUser, id: string) {
  if (!user?.id || typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) unavailable();
  const snapshot = await db.appSnapshot.findFirst({
    where: { buildSessionId: id, buildSession: { userId: user.id, buildType: "app" }, note: { startsWith: "draft @" } },
    orderBy: [{ sourceRevision: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { archive: true, archiveSize: true },
  });
  if (!snapshot || snapshot.archiveSize !== snapshot.archive.byteLength || snapshot.archiveSize > 16 * MiB) unavailable();
  try {
    const tar = await unpack(snapshot.archive, { maxOutputLength: 68 * MiB });
    return await pack(filterTar(tar));
  } catch {
    return unavailable();
  }
}
