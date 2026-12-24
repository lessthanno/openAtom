const STUDIO_TEXT_ENVELOPE_KEYS = ["content", "text", "data"] as const;

/**
 * E2B documents text reads as strings, but older/recycled envd runtimes have
 * occasionally returned the text inside a small response envelope. Normalize
 * only known text envelopes at the service boundary. Arbitrary objects are
 * rejected so they can never leak into the browser as `[object Object]`.
 */
export function normalizeStudioTextFile(payload: unknown): string {
  if (typeof payload === "string") return payload;
  if (payload instanceof Uint8Array) return Buffer.from(payload).toString("utf8");

  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    for (const key of STUDIO_TEXT_ENVELOPE_KEYS) {
      if (typeof record[key] === "string") return record[key];
    }
  }

  throw new TypeError("Studio sandbox returned a non-text payload for a source file");
}
