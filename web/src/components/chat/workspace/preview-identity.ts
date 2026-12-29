// Each editor origin holds independent anonymous app identities per project.
// Never accept a storage key, project ID or reply origin chosen by the app.
const fields = ["playerId", "vue-task-user-id"] as const;
const valid = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{16,80}$/.test(value);

export function respondToPreviewIdentity(
  event: MessageEvent,
  frame: Window | null | undefined,
  origin: string,
  project: string,
) {
  if (!frame || event.source !== frame || event.origin !== origin ||
      !/^https:\/\/3000-[a-z0-9-]+\.e2b\.app$/.test(origin) ||
      !/^[a-z0-9_-]{1,191}$/i.test(project) ||
      event.data?.type !== "oa:identity-request" || !valid(event.data.nonce) ||
      event.data.scope !== "oa-preview-" + project) return;
  const stored: Record<string, string> = {};
  try {
    for (const field of fields) {
      const key = "openatom:preview:v1:" + project + ":" + field;
      const saved = localStorage.getItem(key);
      const prior = event.data.prior?.[field];
      const value = valid(saved) ? saved : valid(prior) ? prior : crypto.randomUUID();
      if (saved !== value) localStorage.setItem(key, value);
      stored[field] = value;
    }
    frame.postMessage({ type: "oa:identity-result", nonce: event.data.nonce, stored }, origin);
  } catch {
    frame.postMessage({ type: "oa:identity-result", nonce: event.data.nonce, stored: null }, origin);
  }
}
