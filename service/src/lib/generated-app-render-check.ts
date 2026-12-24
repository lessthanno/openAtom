import { sourceContainsTransientScaffoldMarker } from "@/modules/app/studio-source-authority";

const MOUNT_GATE_RE = /if\s*\(\s*!\s*(?:is|has)?mounted\s*\)/gi;
const BLOCKING_RENDER_TEXT_RE =
  /(?:failed to compile|module not found|unhandled runtime error|application error:\s*(?:a client-side exception|a server-side exception has occurred))/i;

/**
 * Identify platform/build/scaffold text in the server-rendered document.
 * Business-domain errors (for example a rate-limited price feed) deliberately
 * stay in Preview and are repaired through the conversation instead of being
 * promoted to an Atoms delivery failure.
 */
export function extractBlockingGeneratedHtmlSignals(html: string): string[] {
  const visibleText = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:nbsp|#160);/gi, " ")
    .replace(/&#(?:39|x27);|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();

  if (sourceContainsTransientScaffoldMarker({ renderedHtml: html })) {
    const rootMarker = /<html\b[^>]*\sdata-atoms-transient-scaffold\s*=\s*["']v1["']/i.test(html);
    const diagnostic = rootMarker
      ? 'Scaffold marker on <html>. Inspect app/layout.tsx and remove the obsolete data-atoms-transient-scaffold="v1" attribute from the root. Verify app/page.tsx contains the actual app. Do not edit unrelated loading states.'
      : "Starter scaffold marker remains. Inspect frontend/src/App.tsx and replace the placeholder with the requested app before retrying.";
    return BLOCKING_RENDER_TEXT_RE.test(visibleText) ? [diagnostic, visibleText.slice(0, 500)] : [diagnostic];
  }
  if (!BLOCKING_RENDER_TEXT_RE.test(visibleText)) return [];
  return [visibleText.slice(0, 500)];
}

/**
 * Detect the generated-app anti-pattern that server-renders a viewport-sized,
 * invisible page until a client effect runs. HTTP verification reports 200 for
 * this code even though a failed or delayed hydration leaves users with a
 * permanently blank preview.
 *
 * Small, same-sized placeholders for dynamic fragments remain valid; this only
 * rejects an early mount gate that combines an invisible result with viewport
 * sizing.
 */
export function hasBlockingFullPageMountGate(source: string): boolean {
  for (const match of source.matchAll(MOUNT_GATE_RE)) {
    const gate = source.slice(match.index ?? 0, (match.index ?? 0) + 1_600);
    const returnsBeforeMount = /return\s*(?:\(|<)/i.test(gate);
    const hidesContent = /visibility\s*:\s*["']hidden["']/i.test(gate) || /className\s*=\s*["'][^"']*(?:\binvisible\b|\bopacity-0\b)[^"']*["']/i.test(gate);
    const fillsViewport =
      /(?:minHeight|height)\s*:\s*["']100(?:d|s|l)?vh["']/i.test(gate) || /className\s*=\s*["'][^"']*\b(?:min-h-screen|h-screen)\b[^"']*["']/i.test(gate);

    if (returnsBeforeMount && hidesContent && fillsViewport) return true;
  }
  return false;
}
