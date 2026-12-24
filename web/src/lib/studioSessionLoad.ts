export type StudioSessionLoadDisposition =
  | { kind: "ok"; session: Record<string, unknown> }
  | { kind: "missing" }
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "error"; status: number; reason: "http" | "invalid-response" };

export function classifyStudioSessionLoad(status: number, payload: unknown): StudioSessionLoadDisposition {
  if (status === 401) return { kind: "unauthorized" };
  if (status === 403) return { kind: "forbidden" };
  if (status === 404) return { kind: "missing" };
  if (status < 200 || status >= 300) return { kind: "error", status, reason: "http" };

  if (!payload || typeof payload !== "object") {
    return { kind: "error", status: 502, reason: "invalid-response" };
  }

  const session = (payload as { session?: unknown }).session;
  if (session === null) return { kind: "missing" };
  if (!session || typeof session !== "object" || Array.isArray(session)) {
    return { kind: "error", status: 502, reason: "invalid-response" };
  }

  return { kind: "ok", session: session as Record<string, unknown> };
}
