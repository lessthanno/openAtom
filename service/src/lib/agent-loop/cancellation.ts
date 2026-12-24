export const CANCELLATION_POLL_INTERVAL_MS = 250;

export interface DistributedCancellationBinding {
  cancelled: () => boolean;
  stop: () => Promise<void>;
}

export function bindDistributedCancellationToAbortController(
  controller: AbortController,
  isCancellationRequested: (() => Promise<boolean>) | undefined,
  pollIntervalMs = CANCELLATION_POLL_INTERVAL_MS
): DistributedCancellationBinding {
  let stopped = false;
  let cancellationObserved = false;
  let inFlight: Promise<void> | null = null;

  const poll = () => {
    if (stopped || controller.signal.aborted || inFlight || !isCancellationRequested) return;
    const current = isCancellationRequested()
      .then((requested) => {
        if (!stopped && requested) {
          cancellationObserved = true;
          controller.abort();
        }
      })
      .catch(() => {
        // Redis/control-plane probe failures are transient. The owning request
        // timeout remains active and the next poll retries the distributed flag.
      })
      .finally(() => {
        if (inFlight === current) inFlight = null;
      });
    inFlight = current;
  };

  poll();
  const timer = isCancellationRequested ? setInterval(poll, Math.max(25, pollIntervalMs)) : null;
  timer?.unref?.();

  return {
    cancelled: () => cancellationObserved,
    stop: async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      await inFlight;
    },
  };
}

export class ClaudeRequestCancelledError extends Error {
  constructor() {
    super("Claude model request cancelled by Studio turn");
    this.name = "ClaudeRequestCancelledError";
  }
}

export class StudioSandboxToolCancelledError extends Error {
  readonly reason = "cancelled" as const;

  constructor() {
    super("Studio sandbox command cancelled by owning turn");
    this.name = "StudioSandboxToolCancelledError";
  }
}
