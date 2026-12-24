// Covers both the fetch and body reader. An auth lookup or a half-closed
// stream may not settle promptly even when the underlying fetch is aborted.
export const STATUS_TIMEOUT_MS = 20_000;
export const RESTORE_TIMEOUT_MS = 260_000;

export async function previewRequest<T>(controller: AbortController, timeout: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const { signal } = controller;
  signal.throwIfAborted();
  const timer = setTimeout(() => controller.abort(new DOMException("Preview request timed out", "TimeoutError")), timeout);
  let stop!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([interrupted, run(signal)]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
