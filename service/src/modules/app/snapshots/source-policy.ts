import { redactText } from "@/common/redaction/redactor";

export function validSourcePath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 512 &&
    !/[\\:%\x00-\x1f\x7f]/.test(path) &&
    path.split("/").every(part => !!part && part !== "." && part !== ".." && !/[ .]$/.test(part));
}

// Restrict both history and downloads to code and known build manifests.
// No hidden runtime files, generated delivery instructions, dumps or uploads.
export function readableSourcePath(path: string): boolean {
  if (!validSourcePath(path) || path.split("/").some(part => part.startsWith("."))) return false;
  if (/(?:^|\/)(?:node_modules|dist|build|coverage|pgdata|storage|uploads?|data|logs?|backups?|private|cache|tmp|seeds?|fixtures?|dumps?|sessions?|exports?)(?:\/|$)/i.test(path)) return false;
  if (/(?:^|[./_-])(?:secrets?|credentials?|tokens?|passwords?|passwd|keys?|env|id_rsa|auth-data|service-account|skill|agents|claude|harness)(?:$|[./_-])/i.test(path)) return false;
  return /\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|less|html|svg|prisma|sql)$/i.test(path) ||
    /(?:^|\/)(?:package|tsconfig(?:\.[\w-]+)?|jsconfig|components)\.json$/i.test(path) || /^README\.md$/i.test(path);
}

const PRIVATE_TEXT = [
  /-----BEGIN [\w ]*PRIVATE KEY-----|(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|https?):\/\/[^\s/@]+:[^\s/@]+@/i,
  /\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[\w-]{20,}|github_pat_[\w-]{20,}|xox[baprs]-[\w-]{10,})\b/,
  /(?:api[_-]?key|(?:access|refresh|auth)?[_-]?token|client[_-]?secret|password|passwd|secret|authorization|cookie|private[_-]?key|database_url)["']?\s*[:=]\s*(?:["'\x60][^"'\x60\r\n$]{1,}|[a-z0-9_+/=-]{12,})/i,
  /\b(?:Bearer|Basic)\s+[a-z0-9_./+=-]{6,}/i,
  /data:(?:image|application)\/[^,\s]+;base64,[\w+/=]{128,}/i,
];

export function readableSourceText(text: string): boolean {
  return !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) &&
    redactText(text) === text && !PRIVATE_TEXT.some(pattern => pattern.test(text));
}
