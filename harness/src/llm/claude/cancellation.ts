import { createLogger, getOpenObserveConfigFromEnv } from "@atoms-demo/logger";
import { type RunClaudeOptions } from "../claude-cli";

export const log = createLogger({
  name: "harness-claude-sdk",
  openobserve: getOpenObserveConfigFromEnv("harness") ?? false,
});

const CANCELLATION_POLL_INTERVAL_MS = 100;

export const TURN_CANCELLED_ABORT_REASON = "studio-turn-cancelled";

export function monitorCancellation(options: RunClaudeOptions, abort: AbortController): () => void {
  const probe = options.isCancellationRequested;
  if (!probe) return () => {};
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = async (): Promise<void> => {
    if (stopped || abort.signal.aborted) return;
    try {
      if (await probe()) {
        abort.abort(TURN_CANCELLED_ABORT_REASON);
        return;
      }
    } catch (error) {
      log.warn({ message: error instanceof Error ? error.message : String(error) }, "turn cancellation probe failed");
    }
    if (!stopped && !abort.signal.aborted) timer = setTimeout(() => void poll(), CANCELLATION_POLL_INTERVAL_MS);
  };
  void poll();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
