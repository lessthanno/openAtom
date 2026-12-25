import { Sandbox } from "e2b";
import { acquireStudioRuntimeLease, type StudioRuntimeLeaseRedis } from "@/modules/app/studio-runtime-lease";
import { STUDIO_PAUSE_ON_TIMEOUT, STUDIO_SANDBOX_LEASE_MS } from "@/modules/app/studio-sandbox-lifetime";
import { getRuntimeRedis } from "./runtime-redis";
import type { AppRuntimeEnv } from "./runtime/environment";

const SLOT = "atoms:studio:prewarm";
const CREATE_MS = 30_000;
export const WARM_IDLE_MS = 120_000;
export const WARM_WAIT_MS = 10_000;

type Stage = "creating" | "busy" | "ready" | "claimed" | "expired" | "failed" | "wait-timeout" | "discarded" | "cleanup-failed";

// The detached turn owns its own handle. Redis shares only a semaphore,
// never a sandbox ID. No other turn can claim or recycle this workspace.
export function prewarmForTurn(
  env: Pick<AppRuntimeEnv, "E2B_TEMPLATE_ID" | "E2B_API_KEY">,
  report: (stage: Stage) => void,
  redis: StudioRuntimeLeaseRedis = getRuntimeRedis()
) {
  let closed = false;
  let claimed = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const started = Date.now();
  const pending = (async () => {
    // If the process exits, the provider lease expires before this slot.
    const slot = await acquireStudioRuntimeLease(redis, SLOT, {
      ttlMs: CREATE_MS + WARM_IDLE_MS + 30_000, autoRenew: false,
    });
    if (!slot) {
      report("busy");
      return null;
    }
    const release = () => void slot.release().catch(() => {});
    if (closed || Date.now() - started > 5_000) {
      release();
      return null;
    }
    report("creating");
    // On a lost create response the provider may still allocate. Leave the
    // semaphore to expire after the short provider lease in that case.
    const sandbox = await Sandbox.create(env.E2B_TEMPLATE_ID, {
      apiKey: env.E2B_API_KEY,
      timeoutMs: WARM_IDLE_MS + 15_000,
      requestTimeoutMs: CREATE_MS,
      ...(STUDIO_PAUSE_ON_TIMEOUT ? { lifecycle: { onTimeout: "pause" as const } } : {}),
    });
    if (!closed) {
      report("ready");
      idle = setTimeout(() => {
        report("expired");
        dispose();
      }, WARM_IDLE_MS);
      idle.unref?.();
    }
    return { sandbox, release };
  })().catch(() => {
    report("failed");
    return null;
  });

  function dispose() {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    // Creation has no reliable abort. Reap a late result before freeing the slot.
    void pending.then(async entry => {
      if (!entry) return;
      await entry.sandbox.kill({ requestTimeoutMs: 5_000 });
      report("discarded");
      entry.release();
    }).catch(() => report("cleanup-failed"));
  }

  async function take() {
    if (closed || claimed) return null;
    claimed = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => {
        report("wait-timeout");
        resolve(null);
      }, WARM_WAIT_MS);
    });
    try {
      const entry = await Promise.race([pending, timeout]);
      if (!entry || closed) return null;
      clearTimeout(idle);
      // Confirm the sandbox still exists and replace its short idle lifetime.
      await entry.sandbox.setTimeout(STUDIO_SANDBOX_LEASE_MS, { requestTimeoutMs: 5_000 });
      if (closed) return null;
      closed = true;
      entry.release();
      report("claimed");
      return entry.sandbox;
    } catch {
      report("failed");
      return null;
    } finally {
      clearTimeout(timer);
      dispose();
    }
  }
  return { take, dispose };
}
