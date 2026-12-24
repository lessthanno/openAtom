export type StudioBackTarget = { kind: "history" } | { kind: "href"; href: string };

const STUDIO_EDITOR_PATH = /\/studio\/app\/[^/]+\/editor/;

export const STUDIO_BACK_FALLBACK_HREF = "/";

function stripBasePath(pathname: string, basePath = ""): string {
  const base = basePath.replace(/\/$/, "");
  if (base && (pathname === base || pathname.startsWith(`${base}/`))) {
    return pathname.slice(base.length) || "/";
  }
  return pathname || "/";
}

function sameOriginAppHref(referrer: string | undefined, origin: string, currentPathname: string, basePath = ""): string | null {
  if (!referrer) return null;
  try {
    const url = new URL(referrer);
    if (url.origin !== origin) return null;
    const current = stripBasePath(currentPathname, basePath);
    const pathname = stripBasePath(url.pathname, basePath);
    if (!pathname.startsWith("/") || pathname === current || STUDIO_EDITOR_PATH.test(pathname)) return null;
    return `${pathname}${url.search}`;
  } catch {
    return null;
  }
}

/**
 * Studio editor back: prefer in-app history, then a same-origin referrer,
 * then the home page. Never bounce a deep-link onto an unrelated editor session.
 */
export function resolveStudioBackTarget(input: {
  historyIdx?: number;
  historyLength: number;
  currentPathname: string;
  referrer?: string;
  origin: string;
  basePath?: string;
  fallbackHref?: string;
}): StudioBackTarget {
  const fallbackHref = input.fallbackHref ?? STUDIO_BACK_FALLBACK_HREF;
  if (typeof input.historyIdx === "number") {
    if (input.historyIdx > 0) return { kind: "history" };
  } else if (input.historyLength > 1) {
    return { kind: "history" };
  }

  const fromReferrer = sameOriginAppHref(input.referrer, input.origin, input.currentPathname, input.basePath);
  if (fromReferrer) return { kind: "href", href: fromReferrer };
  return { kind: "href", href: fallbackHref };
}
