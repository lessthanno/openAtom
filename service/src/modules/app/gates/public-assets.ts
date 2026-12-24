import { extractPreviewScriptAssets } from "../preview-proxy-source";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import { previewFetchSignal, runPreviewVerificationOperation, StudioCancellationProbe, waitForPreviewProbeRetry } from "../studio-turn-support";

export async function verifyPublicPreviewAssets(previewUrl: string, isCancellationRequested?: StudioCancellationProbe): Promise<string[]> {
  let issues: string[] = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    issues = await verifyPublicPreviewAssetsOnce(previewUrl, isCancellationRequested);
    if (issues.length === 0) return [];
    if (attempt < 4) await waitForPreviewProbeRetry(1_000, isCancellationRequested);
  }
  return issues;
}

async function verifyPublicPreviewAssetsOnce(previewUrl: string, isCancellationRequested?: StudioCancellationProbe): Promise<string[]> {
  const issues: string[] = [];
  try {
    const pageResponse = await runPreviewVerificationOperation(
      (cancellationSignal) =>
        fetch(previewUrl, {
          signal: previewFetchSignal(cancellationSignal),
        }),
      isCancellationRequested
    );
    if (!pageResponse.ok) {
      return [`Public Preview did not return HTTP 200. Got: ${pageResponse.status}`];
    }

    const html = await pageResponse.text();
    const assets = extractPreviewScriptAssets(html, previewUrl).slice(0, 40);
    if (assets.length === 0) {
      return ["Public Preview HTML did not include any client scripts, so hydration cannot be verified."];
    }

    const assetResults = await runPreviewVerificationOperation(
      (cancellationSignal) =>
        Promise.all(
          assets.map(async (asset) => {
            try {
              const response = await fetch(asset.url, {
                headers: asset.sendsOrigin ? { Origin: new URL(previewUrl).origin } : undefined,
                signal: previewFetchSignal(cancellationSignal),
              });
              // Consume the response so pooled connections are reusable during
              // repeated auto-fix verification attempts.
              await response.arrayBuffer();
              return response.ok ? null : `${new URL(asset.url).pathname} -> HTTP ${response.status}${asset.sendsOrigin ? " (browser Origin request)" : ""}`;
            } catch (error) {
              return `${new URL(asset.url).pathname} -> ${error instanceof Error ? error.message : "request failed"}`;
            }
          })
        ),
      isCancellationRequested
    );
    const failures = assetResults.filter((result): result is string => !!result);
    if (failures.length > 0) {
      issues.push("Public Preview client assets are not browser-loadable; the page would remain an inert SSR shell:\n" + failures.slice(0, 12).join("\n"));
    }

    // HMR is a development convenience, not a production delivery
    // capability. The terminal browser-delivery gate below provides stronger
    // evidence: the document loads, React hydrates, controls respond, data
    // survives refresh, and requested downloads are non-empty. Blocking a
    // paid build on HMR made otherwise usable apps loop through Next internals
    // and spend more model turns after the product was already working.
  } catch (error) {
    if (error instanceof StudioBuildCancelledError) throw error;
    issues.push(`Public Preview could not be verified: ${error instanceof Error ? error.message : "request failed"}`);
  }
  return issues;
}
