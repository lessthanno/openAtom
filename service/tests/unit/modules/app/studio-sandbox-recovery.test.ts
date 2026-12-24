import { describe, expect, it, vi } from "vitest";

import { isStudioSandboxLifecycleError, runWithStudioSandboxRecovery, shouldPublishRecoveredRuntime } from "@/modules/app/studio-sandbox-recovery";

describe("Studio sandbox lifecycle recovery", () => {
  it.each([
    new Error("SandboxNotFound: sandbox sbx_1 was not found"),
    new Error("sandbox has expired"),
    new Error("sandbox was reaped by the platform"),
    new Error("E2B sandbox terminated"),
    new Error("Preview port 3000 is closed"),
    new Error("sandbox is probably not running"),
    new Error("request failed, likely due to sandbox timeout"),
    { name: "SandboxNotFoundError", message: "missing" },
  ])("classifies platform lifecycle failures as recoverable", (error) => {
    expect(isStudioSandboxLifecycleError(error)).toBe(true);
  });

  it("does not classify generated-app or provider failures as sandbox lifecycle errors", () => {
    expect(isStudioSandboxLifecycleError(new Error("TypeScript check failed"))).toBe(false);
    expect(isStudioSandboxLifecycleError(new Error("MODEL_PROVIDER_UNAVAILABLE"))).toBe(false);
  });

  it("classifies an E2B lifecycle failure wrapped as a transport cause", () => {
    expect(isStudioSandboxLifecycleError(new Error("request failed", { cause: new Error("SandboxNotFoundError: sbx_1") }))).toBe(true);
  });

  it("recovers once inside the same operation and never exceeds the retry bound", async () => {
    const operation = vi.fn().mockRejectedValueOnce(new Error("sandbox was reaped")).mockResolvedValueOnce("verified");
    const recover = vi.fn().mockResolvedValue(undefined);

    await expect(
      runWithStudioSandboxRecovery({
        operation,
        recover,
        maxRecoveries: 1,
      })
    ).resolves.toBe("verified");

    expect(operation).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("rethrows the second lifecycle failure after the configured recovery bound", async () => {
    const operation = vi.fn().mockRejectedValue(new Error("sandbox expired"));
    const recover = vi.fn().mockResolvedValue(undefined);

    await expect(runWithStudioSandboxRecovery({ operation, recover, maxRecoveries: 1 })).rejects.toThrow("sandbox expired");
    expect(operation).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("does not publish a recovered runtime after cancel or settlement", () => {
    expect(shouldPublishRecoveredRuntime({ ownerCurrent: true, settled: false, cancelled: false })).toBe(true);
    expect(shouldPublishRecoveredRuntime({ ownerCurrent: false, settled: false, cancelled: false })).toBe(false);
    expect(shouldPublishRecoveredRuntime({ ownerCurrent: true, settled: true, cancelled: false })).toBe(false);
    expect(shouldPublishRecoveredRuntime({ ownerCurrent: true, settled: false, cancelled: true })).toBe(false);
  });
});
