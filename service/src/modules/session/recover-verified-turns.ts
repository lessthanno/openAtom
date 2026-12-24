import { isMissingStudioLifecycleTable } from "../app/studio-build-event.repository";

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

// Older clients misclassified "passed render verification" as an error and
// autosaved it. Only a successful journal entry for that very turn can undo it.
export async function recoverVerifiedTurns(history: unknown, read: (ids: string[]) => Promise<unknown[]>) {
  if (!Array.isArray(history)) return history;
  const candidates = history.filter(
    (m) => m?.role === "assistant" && m.turnStatus === "failed" && m.problem?.code === "STUDIO_VERIFICATION_FAILED" && typeof m.turnId === "string"
  );
  if (!candidates.length) return history;
  const verified = new Map<string, string>();
  try {
    for (const entry of await read(candidates.map((m) => m.turnId))) {
      if (!record(entry) || entry.terminalStatus !== "completed" || !record(entry.source) || entry.source.kind !== "snapshot") continue;
      if (typeof entry.turnId === "string" && typeof entry.summary === "string" && entry.summary.trim()) verified.set(entry.turnId, entry.summary);
    }
  } catch (error) {
    if (isMissingStudioLifecycleTable(error)) return history;
    throw error;
  }
  return history.map((message) => {
    if (!candidates.includes(message) || !verified.has(message.turnId)) return message;
    const { problem, ...rest } = message;
    return { ...rest, content: verified.get(message.turnId), turnStatus: "completed", contentFinalized: true };
  });
}
