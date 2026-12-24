const PENDING_STUDIO_PROMPT_KEY = "atoms:studio:pendingPrompt";

export function createStudioSid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 14);
}

function pendingStudioPromptStorageKey(sid: string): string {
  return `${PENDING_STUDIO_PROMPT_KEY}:${sid}`;
}

export function writePendingStudioPrompt(sid: string, prompt: string): boolean {
  if (typeof window === "undefined") return false;
  const text = prompt.trim();
  if (!sid || !text) return false;
  try {
    window.sessionStorage.setItem(pendingStudioPromptStorageKey(sid), text);
    return true;
  } catch {
    return false;
  }
}

export function readPendingStudioPrompt(sid: string): string | null {
  if (typeof window === "undefined" || !sid) return null;
  try {
    const key = pendingStudioPromptStorageKey(sid);
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    window.sessionStorage.removeItem(key);
    const text = raw.trim();
    return text || null;
  } catch {
    return null;
  }
}
