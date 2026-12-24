/** Coerce any error shape into a renderable string. Service APIs return
 *  `{ code, message, details }`; some SSE events return plain strings;
 *  exceptions are Error objects. `setError` should NEVER receive a raw object
 *  or React will crash with "Objects are not valid as a React child". */

export function toErrorString(raw: unknown, fallback = "Request failed"): string {
  if (raw == null) return fallback;
  if (typeof raw === "string") return raw;
  if (raw instanceof Error) return raw.message || fallback;
  if (typeof raw === "object") {
    const r = raw as { message?: unknown; code?: unknown };
    if (typeof r.message === "string" && r.message) return r.message;
    try {
      return JSON.stringify(raw);
    } catch {
      /* fall through */
    }
  }
  if (typeof raw === "number" || typeof raw === "boolean" || typeof raw === "bigint") return String(raw);
  return fallback;
}

export function decodeStudioFilePayload(payload: unknown, ok = true): string {
  const record = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  if (ok && typeof record?.content === "string") return record.content;

  if (ok && record && "content" in record) {
    try {
      return JSON.stringify(record.content, null, 2);
    } catch {
      return "// invalid file response: content could not be serialized";
    }
  }

  if (ok) return "// invalid file response: expected text content";

  const error = record?.error ?? record?.message ?? payload;
  return `// ${toErrorString(error, "Could not read this file")}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function stringFromCandidates(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

export function extractApiProblem(payload: unknown, fallback = "Request failed"): { code?: string; message: string } {
  const root = asRecord(payload);
  const errorRecord = asRecord(root?.error);
  const messageRecord = asRecord(root?.message);
  const code = stringFromCandidates(errorRecord?.code, messageRecord?.code, root?.code);
  const message =
    stringFromCandidates(errorRecord?.message, messageRecord?.message, root?.message, root?.error) ??
    toErrorString(errorRecord ?? messageRecord ?? root ?? payload, fallback);
  return {
    ...(code ? { code } : {}),
    message,
  };
}
