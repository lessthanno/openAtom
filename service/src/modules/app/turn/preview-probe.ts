import { type BrowserDeliveryGateResult } from "@/lib/browser-delivery-gate";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";

export function isTransientPreviewDeliveryFailure(result: BrowserDeliveryGateResult): boolean {
  if (!result.evidence) return true;
  const evidence = result.evidence;
  // Waiting for another paint cannot repair malformed JSON or a missing probe file.
  if (evidence.manifestError || (!evidence.manifestFound && result.issues.some((issue) => issue.includes(".atoms-delivery.json")))) return false;
  return (
    evidence.documentStatus !== 200 ||
    evidence.visibleTextLength === 0 ||
    evidence.bodyWidth === 0 ||
    evidence.bodyHeight === 0 ||
    evidence.mainVisibleTextLength === 0 ||
    evidence.mainWidth === 0 ||
    evidence.mainHeight === 0 ||
    !evidence.hydrated ||
    evidence.stuckLoading.length > 0
  );
}

export type StudioCancellationProbe = () => boolean | Promise<boolean>;

export const PREVIEW_CANCELLATION_POLL_MS = 100;

export async function runPreviewVerificationOperation<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  isCancellationRequested?: StudioCancellationProbe,
  onCancel?: () => void | Promise<void>
): Promise<T> {
  if (isCancellationRequested && (await isCancellationRequested())) throw new StudioBuildCancelledError();

  const abort = new AbortController();
  if (!isCancellationRequested) return operation(abort.signal);

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      callback();
    };
    const poll = async () => {
      if (settled) return;
      let cancelled = false;
      try {
        cancelled = Boolean(await isCancellationRequested());
      } catch {
        // A transient Redis read failure must not fail a valid verification.
      }
      if (cancelled) {
        finish(() => {
          abort.abort("studio-turn-cancelled");
          if (onCancel) void Promise.resolve(onCancel()).catch(() => {});
          reject(new StudioBuildCancelledError());
        });
        return;
      }
      timer = setTimeout(() => void poll(), PREVIEW_CANCELLATION_POLL_MS);
    };

    operation(abort.signal).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    );
    void poll();
  });
}

export const waitForPreviewProbeRetry = (delayMs: number, isCancellationRequested?: StudioCancellationProbe): Promise<void> =>
  runPreviewVerificationOperation(
    (signal) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delayMs);
        signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      }),
    isCancellationRequested
  );

export function previewFetchSignal(cancellationSignal: AbortSignal): AbortSignal {
  return AbortSignal.any([cancellationSignal, AbortSignal.timeout(20_000)]);
}
