import { describe, expect, it, vi } from "vitest";

import { verifyRepairableStudioBuildGates, verifyStudioWorkspaceBeforeRepair } from "@/modules/app/studio-build-gate-repair";

describe("verifyRepairableStudioBuildGates", () => {
  it("returns strict code, database, and browser diagnostics for the existing coder repair loop", async () => {
    const evaluate = vi.fn(async (gate: "code" | "database" | "browser") =>
      gate === "database"
        ? { status: "failed" as const, evidence: ["Persistence manifest did not survive reload."] }
        : { status: "passed" as const, evidence: [`${gate} passed`] }
    );

    await expect(
      verifyRepairableStudioBuildGates({
        requiredGates: ["code", "database", "browser", "deploy"],
        evaluate,
      })
    ).resolves.toEqual({
      ok: false,
      issues: ["Database completion gate: Persistence manifest did not survive reload."],
    });
    expect(evaluate.mock.calls.map(([gate]) => gate)).toEqual(["code", "database", "browser"]);
  });

  it("turns a thrown authoritative gate check into a bounded repair diagnostic", async () => {
    await expect(
      verifyRepairableStudioBuildGates({
        requiredGates: ["browser"],
        evaluate: async () => {
          throw new Error("Preview port 3000 is closed during the browser completion gate.");
        },
      })
    ).resolves.toEqual({
      ok: false,
      issues: ["Browser completion gate could not run: Preview port 3000 is closed during the browser completion gate."],
    });
  });

  it("does not reroute deploy verification through the coder repair loop", async () => {
    const evaluate = vi.fn();

    await expect(verifyRepairableStudioBuildGates({ requiredGates: ["deploy"], evaluate })).resolves.toEqual({ ok: true, issues: [] });
    expect(evaluate).not.toHaveBeenCalled();
  });
});

describe("verifyStudioWorkspaceBeforeRepair", () => {
  it("rechecks a transient Preview failure before starting another model repair", async () => {
    const verify = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        issues: ["Browser completion gate: Browser rendered only an application shell; the main content region was missing."],
      })
      .mockResolvedValueOnce({ ok: true, issues: [] });
    const beforeRetry = vi.fn();

    await expect(verifyStudioWorkspaceBeforeRepair({ verify, beforeRetry })).resolves.toEqual({ ok: true, issues: [] });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(beforeRetry).toHaveBeenCalledTimes(1);
  });

  it("does not hide a deterministic source or delivery-manifest failure behind a retry", async () => {
    const result = {
      ok: false,
      issues: ["Browser completion gate: Required browser delivery probes are missing because .atoms-delivery.json was not created."],
    };
    const verify = vi.fn().mockResolvedValue(result);
    const beforeRetry = vi.fn();

    await expect(verifyStudioWorkspaceBeforeRepair({ verify, beforeRetry })).resolves.toEqual(result);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(beforeRetry).not.toHaveBeenCalled();
  });
});
