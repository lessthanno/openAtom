import { afterEach, describe, expect, it, vi } from "vitest";

import { startStudioSandboxLifetimeKeeper, STUDIO_SANDBOX_LEASE_MS, STUDIO_SANDBOX_RENEW_INTERVAL_MS } from "@/modules/app/studio-sandbox-lifetime";

afterEach(() => {
  vi.useRealTimers();
});

describe("startStudioSandboxLifetimeKeeper", () => {
  it("exports one lease constant used by allocate, restore, and runner", () => {
    expect(STUDIO_SANDBOX_LEASE_MS).toBe(60 * 60 * 1000);
    expect(STUDIO_SANDBOX_RENEW_INTERVAL_MS).toBe(20 * 60 * 1000);
  });

  it("renews before lease expiry while the owner is current", async () => {
    vi.useFakeTimers();
    const setTimeout = vi.fn().mockResolvedValue(undefined);
    const isOwnerCurrent = vi.fn().mockResolvedValue(true);
    const onFailure = vi.fn();
    const keeper = startStudioSandboxLifetimeKeeper({
      sandbox: { setTimeout },
      signal: new AbortController().signal,
      isOwnerCurrent,
      onFailure,
    });

    await vi.advanceTimersByTimeAsync(STUDIO_SANDBOX_RENEW_INTERVAL_MS);
    expect(setTimeout).toHaveBeenCalledWith(STUDIO_SANDBOX_LEASE_MS);
    keeper.stop();
  });

  it("stops renewal on abort without extending a stale sandbox", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const setTimeout = vi.fn().mockResolvedValue(undefined);
    const keeper = startStudioSandboxLifetimeKeeper({
      sandbox: { setTimeout },
      signal: controller.signal,
      isOwnerCurrent: async () => true,
      onFailure: async () => undefined,
    });
    controller.abort();
    await vi.advanceTimersByTimeAsync(STUDIO_SANDBOX_RENEW_INTERVAL_MS * 2);
    expect(setTimeout).not.toHaveBeenCalled();
    keeper.stop();
  });

  it("signals one runtime failure when renewal throws", async () => {
    vi.useFakeTimers();
    const onFailure = vi.fn().mockResolvedValue(undefined);
    startStudioSandboxLifetimeKeeper({
      sandbox: {
        setTimeout: vi.fn().mockRejectedValue(new Error("e2b timeout rpc failed")),
      },
      signal: new AbortController().signal,
      isOwnerCurrent: async () => true,
      onFailure,
    });
    await vi.advanceTimersByTimeAsync(STUDIO_SANDBOX_RENEW_INTERVAL_MS);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});
