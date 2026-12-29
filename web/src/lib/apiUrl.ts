/**
 * Browser API client. Requests stay same-origin and Next.js proxies `/api/*` to
 * the service. The only credential is the anonymous visitor token, which is
 * created on first use, so no page needs a sign-in step.
 */
export const BASE_PATH = "";
export const VISITOR_TOKEN_STORAGE = "atoms_visitor_token";

export type VisitorQuota = { usedToday: number; dailyLimit: number; remainingToday: number } | null;

export function withBasePath(path: string): string {
  return path.startsWith("/") || /^https?:\/\//i.test(path) ? path : `/${path}`;
}

let memoryToken: string | null = null;
let pendingToken: Promise<string> | null = null;

function readToken(): string | null {
  try {
    return window.localStorage.getItem(VISITOR_TOKEN_STORAGE) ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

function storeToken(token: string | null): void {
  memoryToken = token;
  try {
    if (token) window.localStorage.setItem(VISITOR_TOKEN_STORAGE, token);
    else window.localStorage.removeItem(VISITOR_TOKEN_STORAGE);
  } catch {
    // Storage can be blocked in private windows; the in-memory token lasts for this tab.
  }
}

async function requestToken(): Promise<string> {
  const response = await fetch("/api/visitor", { method: "POST", credentials: "omit", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(response.status === 429 ? "Too many requests. Try again in a moment." : "Could not reach the service. Try again later.");
  }
  const { token } = (await response.json()) as { token: string };
  // A browser without Web Locks may already have received a visitor in another tab.
  const existing = readToken();
  if (existing) return existing;
  storeToken(token);
  return token;
}

/** Parallel first requests share one visitor instead of creating several. */
function ensureToken(): Promise<string> {
  const stored = readToken();
  if (stored) return Promise.resolve(stored);
  // On a cold start another tab can finish creating a visitor while this tab waits.
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  const createOnce = async (): Promise<string> => {
    if (!locks) return requestToken();
    return await locks.request(VISITOR_TOKEN_STORAGE, async () => {
      // Storage events and lock grants use different queues across renderers.
      // Give a pending storage event a turn, then recheck before provisioning.
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      return readToken() ?? requestToken();
    });
  };
  pendingToken ??= createOnce().finally(() => {
    pendingToken = null;
  });
  return pendingToken;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const send = (token: string) => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    return fetch(path, { ...init, headers, credentials: "omit" });
  };
  const token = await ensureToken();
  const response = await send(token);
  if (response.status !== 401) return response;
  // Expired after 30 days, or the server was reset: continue as a new visitor.
  if (readToken() === token) storeToken(null);
  return send(await ensureToken());
}
