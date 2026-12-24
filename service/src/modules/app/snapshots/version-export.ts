import { redactText } from "@/common/redaction/redactor";
import { UnprocessableEntityException } from "@nestjs/common";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

const unpack = promisify(gunzip);
const pack = promisify(gzip);
const MAX_BYTES = 64 * 1024 * 1024;
const BLOCK = 512;
const OMIT =
  /^(?:\..*|node_modules|pgdata|\.harness-runtime|coverage|cache|logs?|backups?|secrets?|credentials?|SKILL\.md|AGENTS\.md|id_rsa|id_ed25519|.*\.(?:pem|key|pfx|p12|sqlite\d*|db|dump|log|tsbuildinfo|env|bak))$/i;
const SECRET =
  /(?:\b(?:[\w-]*(?:api[_-]?key|secret|password|access[_-]?token|auth[_-]?token|private[_-]?key|database_url))["']?\s*[:=]\s*["'`][^$"'`\s]{4,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:postgres(?:ql)?|mysql|rediss?):\/\/[^\s/]+:[^\s/]+@|\b(?:gh[pousr]_|github_pat_|AKIA|AIza)[\w-]{12,})/i;

function reject(): never {
  throw new UnprocessableEntityException({
    code: "VERSION_EXPORT_UNSAFE",
    message: "This version cannot be opened safely. Check its source files and remove credentials before trying again.",
  });
}

export function safeDisplayName(name: string | undefined | null) {
  const text = name?.trim();
  if (
    !text ||
    text.length > 100 ||
    /[\r\n@]|https?:|\d{8}|(?:password|token|secret|api[_-]?key)\s*[:=]/i.test(text) ||
    redactText(text) !== text ||
    SECRET.test(text)
  )
    return "Web app";
  return text;
}

// Snapshots are gzip-compressed GNU/ustar archives with a single app/ root.
// Rebuild regular files in memory. Never extract untrusted paths onto this server,
// preserve tar ownership metadata, or pass links and extension records to the sandbox.
function octal(header: Buffer, at: number, length: number) {
  const text = header
    .toString("ascii", at, at + length)
    .replace(/\0.*$/, "")
    .trim();
  if (!/^[0-7]+$/.test(text)) reject();
  return parseInt(text, 8);
}

function field(block: Buffer, begin: number, length: number) {
  return block
    .subarray(begin, begin + length)
    .toString("utf8")
    .split("\0")[0];
}

function checksum(header: Buffer) {
  return header.reduce((total, b, i) => total + (i >= 148 && i < 156 ? 32 : b), 0);
}

function fileHeader(name: string, size: number) {
  const header = Buffer.alloc(BLOCK);
  const split = Buffer.byteLength(name) <= 100 ? -1 : name.lastIndexOf("/");
  const base = name.slice(split + 1);
  if (Buffer.byteLength(base) > 100 || (split >= 0 && Buffer.byteLength(name.slice(0, split)) > 155)) reject();
  header.write(base);
  if (split >= 0) header.write(name.slice(0, split), 345);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(size.toString(8).padStart(11, "0"), 124);
  header.write("00000000000", 136);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  header.write(checksum(header).toString(8).padStart(6, "0") + "\0 ", 148);
  return header;
}

type Entry = { name: string; content: Buffer };

async function filteredEntries(archive: Uint8Array): Promise<Entry[]> {
  if (!archive.length || archive.length > MAX_BYTES) reject();
  const raw = await unpack(archive, { maxOutputLength: MAX_BYTES }).catch(reject);
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let pos = 0;
  let longName: string | undefined;
  while (pos + BLOCK <= raw.length) {
    const header = raw.subarray(pos, pos + BLOCK);
    pos += BLOCK;
    if (header.every((byte) => byte === 0)) break;
    if (checksum(header) !== octal(header, 148, 8)) reject();
    const size = octal(header, 124, 12);
    const content = raw.subarray(pos, pos + size);
    pos += Math.ceil(size / BLOCK) * BLOCK;
    if (pos > raw.length) reject();
    const type = header[156];
    if (type === 76 && size <= 256 && !longName) {
      longName = field(content, 0, size);
      continue;
    }
    const prefix = field(header, 257, 6) === "ustar" ? field(header, 345, 155) : "";
    const name = (longName ?? (prefix ? prefix + "/" : "") + field(header, 0, 100)).replace(/^\.\//, "");
    longName = undefined;
    if (!name.startsWith("app/") || /[\\\u0000-\u001f\ufffd]/.test(name)) reject();
    if (type === 53) continue;
    if (type !== 48 && type !== 0) reject();
    const parts = name.split("/");
    if (parts.some((part) => !part || part === ".." || part === ".")) reject();
    if (parts.some((part) => OMIT.test(part))) continue;
    if (seen.has(name) || seen.size >= 2000) reject();
    seen.add(name);
    entries.push({ name, content });
  }
  if (longName) reject();
  return entries;
}

export async function exportVersion(archive: Uint8Array): Promise<Uint8Array> {
  const files: Buffer[] = [];
  for (const { name, content } of await filteredEntries(archive)) {
    const text = content.toString("utf8");
    if (redactText(text) !== text || SECRET.test(text)) reject();
    files.push(fileHeader(name, content.length), content, Buffer.alloc((BLOCK - (content.length % BLOCK)) % BLOCK));
  }
  if (!files.length) reject();
  files.push(Buffer.alloc(BLOCK * 2));
  return pack(Buffer.concat(files));
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?|css|scss|sass|less|html?|vue|svelte)$/i;
const PRIVATE_PATH =
  /(?:^|\/)(?:data|uploads?|storage|fixtures?|dumps?|private|seeds?|sessions?|history|secrets?|credentials?|tokens?|api[-_]?keys?|env)(?:[./_-]|$)/i;
const PRIVATE_TEXT =
  /(?:\b[\w-]*(?:token|password|api[_-]?key|secret|private[_-]?key|database[_-]?url)["']?\s*[:=]\s*["'`]|\bBearer\s+[^\s"']+|\b\w+:\/\/[^/\s]+:[^/\s]+@|\b(?:sk[-_]|e2b_|gh[pousr]_|github_pat_|xox[baprs]-)[a-z\d_-]{6,})/i;
const MAX_CODE_FILES = 100;
const MAX_CODE_BYTES = 1024 * 1024;
const MAX_FILE_BYTES = 192 * 1024;

// Only the authenticated project owner can request this projection. Do not send
// the archive or unreviewed database, manifest, binary, upload or runtime files.
export async function versionCode(archive: Uint8Array) {
  const files: Array<{ path: string; content: string }> = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let truncated = false;
  let total = 0;
  for (const entry of await filteredEntries(archive)) {
    const path = entry.name.slice("app/".length);
    if (!CODE_FILE.test(path) || PRIVATE_PATH.test(path) || redactText(path) !== path || PRIVATE_TEXT.test(path)) continue;
    const size = entry.content.length;
    if (files.length >= MAX_CODE_FILES || size > MAX_FILE_BYTES || total + size > MAX_CODE_BYTES) {
      truncated = true;
      continue;
    }
    let content: string;
    try {
      content = decoder.decode(entry.content);
    } catch {
      continue;
    }
    if (/[^\t\n\r\x20-\uFFFF]/.test(content) || SECRET.test(content) || PRIVATE_TEXT.test(content) || redactText(content) !== content) continue;
    files.push({ path, content });
    total += size;
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, truncated };
}
