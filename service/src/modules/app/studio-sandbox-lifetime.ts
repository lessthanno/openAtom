export const STUDIO_SANDBOX_LEASE_MS = 60 * 60 * 1000;
// Opt in only where retained sandbox storage is available and budgeted.
export const STUDIO_PAUSE_ON_TIMEOUT = process.env.STUDIO_PAUSE_ON_TIMEOUT === "true";
export const STUDIO_SANDBOX_RENEW_INTERVAL_MS = 20 * 60 * 1000;

export interface StudioSandboxTimeoutPort {
  setTimeout(ms: number): Promise<unknown>;
}

export interface StudioSandboxLifetimeKeeper {
  stop(): void;
}

export function startStudioSandboxLifetimeKeeper(input: {
  sandbox: StudioSandboxTimeoutPort;
  signal: AbortSignal;
  isOwnerCurrent: () => Promise<boolean>;
  onFailure: (cause: unknown) => Promise<void>;
  renewIntervalMs?: number;
  leaseMs?: number;
  schedule?: (callback: () => void, delayMs: number) => { clear(): void };
}): StudioSandboxLifetimeKeeper {
  const leaseMs = input.leaseMs ?? STUDIO_SANDBOX_LEASE_MS;
  const renewIntervalMs = input.renewIntervalMs ?? STUDIO_SANDBOX_RENEW_INTERVAL_MS;
  const schedule =
    input.schedule ??
    ((callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return { clear: () => clearTimeout(timer) };
    });
  let stopped = false;
  let handle: { clear(): void } | undefined;

  const stop = () => {
    stopped = true;
    handle?.clear();
    handle = undefined;
  };

  const tick = async () => {
    if (stopped || input.signal.aborted) {
      stop();
      return;
    }
    try {
      if (!(await input.isOwnerCurrent())) {
        stop();
        return;
      }
      await input.sandbox.setTimeout(leaseMs);
    } catch (error) {
      stop();
      await input.onFailure(error);
      return;
    }
    if (stopped || input.signal.aborted) {
      stop();
      return;
    }
    handle = schedule(() => {
      void tick();
    }, renewIntervalMs);
  };

  input.signal.addEventListener("abort", stop, { once: true });
  handle = schedule(() => {
    void tick();
  }, renewIntervalMs);

  return { stop };
}
