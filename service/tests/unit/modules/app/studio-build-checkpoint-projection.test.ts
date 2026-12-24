import { describe, expect, it } from "vitest";

import type { StudioBuildCheckpoint } from "@atoms-demo/harness";
import { boundedStudioCheckpointFailure, publicStudioBuildCheckpoint } from "@/modules/app/studio-build-checkpoint-projection";

const checkpoint: StudioBuildCheckpoint = {
  executionId: "studio:exec_1",
  graphVersion: 1,
  status: "failed",
  revision: 4,
  updatedAt: "2026-08-15T00:00:00.000Z",
  nodeStates: [{ nodeId: "studio:verifier", status: "failed", error: "raw internal stack" }],
  artifacts: [{ contractId: "verification-report", version: 1, producerNodeId: "studio:verifier", ref: "sandbox:///home/user/app/report.json" }],
  gates: [
    {
      gate: "database",
      required: true,
      status: "failed",
      evidence: ["curl failed: Authorization: Bearer super-secret\nRuntimeError: Aborted()"],
    },
  ],
  beforeSnapshotId: "before",
  afterSnapshotId: "after",
  beforeSnapshot: { id: "before", capturedAt: "2026-08-15T00:00:00.000Z", files: [{ path: "lib/db.ts", digest: "a", size: 3, text: "secret source" }] },
  afterSnapshot: { id: "after", capturedAt: "2026-08-15T00:00:01.000Z", files: [{ path: "lib/db.ts", digest: "b", size: 4, text: "changed source" }] },
  fileDiff: [{ path: "lib/db.ts", action: "Edited", additions: 1, deletions: 1, countsAvailable: true }],
  error: { code: "gate-failed", gate: "database", message: "database gate stderr RuntimeError: Aborted()" },
};

describe("Studio BuildGraph checkpoint projections", () => {
  it("keeps raw bounded evidence in server diagnostics while redacting secrets", () => {
    const diagnostic = boundedStudioCheckpointFailure(checkpoint);
    expect(diagnostic.failedGates[0]?.evidence[0]).toContain("RuntimeError: Aborted()");
    expect(diagnostic.failedGates[0]?.evidence[0]).toContain("Authorization=[REDACTED]");
    expect(JSON.stringify(diagnostic)).not.toContain("super-secret");
  });

  it("sends only a safe short failure and authoritative file diff to browsers", () => {
    const projected = publicStudioBuildCheckpoint(checkpoint);
    expect(projected.beforeSnapshot).toBeUndefined();
    expect(projected.afterSnapshot).toBeUndefined();
    expect(projected.error?.message).toBe("Studio completion verification failed.");
    expect(projected.gates[0]?.evidence).toEqual(["Verification failed. Diagnostic evidence was retained in server logs."]);
    expect(projected.nodeStates[0]?.error).toBe("This build step did not complete.");
    expect(projected.fileDiff).toEqual(checkpoint.fileDiff);
    expect(JSON.stringify(projected)).not.toContain("Aborted");
    expect(JSON.stringify(projected)).not.toContain("secret source");
  });
});
