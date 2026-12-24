import "./studio-restore.setup";
import { describe, expect, it, vi } from "vitest";

import {
  activeTurnRequestAction,
  completeStudioDraftAfterPersistence,
  hasStudioTurnSourceWrite,
  isStudioRuntimeReadyForBuildTurn,
  redisLogHasTurnEnd,
  resolveBuildTurnRestoreRef,
  resolveTurnReconnectRestoreRef,
  shouldIsolateBuildTurnFromPreviewRuntime,
  shouldReapOverlappingStudioTurn,
  shouldReuseLiveRuntimeForRestoreOnlyTurn,
  resolveStudioTerminalStatus,
} from "@/modules/app/studio-turn-support";

describe("shouldReuseLiveRuntimeForRestoreOnlyTurn", () => {
  it("reuses a live runtime when a new Studio session reopens with its BuildSession id as restore ref", () => {
    expect(
      shouldReuseLiveRuntimeForRestoreOnlyTurn({
        message: "",
        requestedSessionId: null,
        restoreFromSid: "6d4c12e0dd15",
        buildSessionId: "6d4c12e0dd15",
        existingSession: {
          sessionId: "s_d6f8e25a657ce28a",
          state: "active",
          buildSessionId: "6d4c12e0dd15",
        },
      })
    ).toBe(true);
  });

  it("does not skip explicit snapshot restores for published apps or versions", () => {
    expect(
      shouldReuseLiveRuntimeForRestoreOnlyTurn({
        message: "",
        requestedSessionId: null,
        restoreFromSid: "cm_snapshot_version",
        buildSessionId: "6d4c12e0dd15",
        existingSession: {
          sessionId: "s_d6f8e25a657ce28a",
          state: "active",
          buildSessionId: "6d4c12e0dd15",
        },
      })
    ).toBe(false);
  });

  it("reuses expired runtime records so stream health checks can revive or re-expire them", () => {
    expect(
      shouldReuseLiveRuntimeForRestoreOnlyTurn({
        message: "",
        requestedSessionId: null,
        restoreFromSid: "6d4c12e0dd15",
        buildSessionId: "6d4c12e0dd15",
        existingSession: {
          sessionId: "s_d6f8e25a657ce28a",
          state: "expired",
          buildSessionId: "6d4c12e0dd15",
        },
      })
    ).toBe(true);
  });

  it("does not reuse closing runtime records", () => {
    expect(
      shouldReuseLiveRuntimeForRestoreOnlyTurn({
        message: "",
        requestedSessionId: null,
        restoreFromSid: "6d4c12e0dd15",
        buildSessionId: "6d4c12e0dd15",
        existingSession: {
          sessionId: "s_d6f8e25a657ce28a",
          state: "closing",
          buildSessionId: "6d4c12e0dd15",
        },
      })
    ).toBe(false);
  });
});

describe("resolveBuildTurnRestoreRef", () => {
  it("does not restore a pre-created first-build session that has no source snapshot", () => {
    expect(
      resolveBuildTurnRestoreRef({
        explicitRestoreFromSid: null,
        buildSessionId: "build_new",
        hasExistingRuntime: false,
        hasRestorableSnapshot: false,
      })
    ).toBeNull();
  });

  it("restores durable source when an existing build lost its E2B runtime", () => {
    expect(
      resolveBuildTurnRestoreRef({
        explicitRestoreFromSid: null,
        buildSessionId: "build_existing",
        hasExistingRuntime: false,
        hasRestorableSnapshot: true,
      })
    ).toBe("build_existing");
  });

  it("restores durable source when Redis still holds a restoring or expired session", () => {
    expect(isStudioRuntimeReadyForBuildTurn({ state: "restoring" })).toBe(false);
    expect(isStudioRuntimeReadyForBuildTurn({ state: "expired" })).toBe(false);
    expect(isStudioRuntimeReadyForBuildTurn({ state: "active" })).toBe(true);
    expect(
      resolveBuildTurnRestoreRef({
        explicitRestoreFromSid: null,
        buildSessionId: "build_existing",
        hasExistingRuntime: isStudioRuntimeReadyForBuildTurn({ state: "restoring" }),
        hasRestorableSnapshot: true,
      })
    ).toBe("build_existing");
  });

  it("isolates a build turn from an in-flight Preview restore even without a displaced lease", () => {
    expect(
      shouldIsolateBuildTurnFromPreviewRuntime({
        displacedPreview: false,
        sessionState: "restoring",
      })
    ).toBe(true);
    expect(
      shouldIsolateBuildTurnFromPreviewRuntime({
        displacedPreview: true,
        sessionState: "active",
      })
    ).toBe(true);
    expect(
      shouldIsolateBuildTurnFromPreviewRuntime({
        displacedPreview: false,
        sessionState: "active",
      })
    ).toBe(false);
    expect(
      shouldIsolateBuildTurnFromPreviewRuntime({
        displacedPreview: false,
        sessionState: "expired",
      })
    ).toBe(false);
  });

  it("reconnects a reaped sandbox from the BuildSession snapshot when originSid is missing", () => {
    expect(
      resolveTurnReconnectRestoreRef({
        restoreFromSid: null,
        originSid: null,
        buildSessionId: "build_existing",
      })
    ).toBe("build_existing");
    expect(
      resolveTurnReconnectRestoreRef({
        restoreFromSid: "snap_explicit",
        originSid: "origin_old",
        buildSessionId: "build_existing",
      })
    ).toBe("snap_explicit");
  });

  it("keeps an explicit restore reference authoritative", () => {
    expect(
      resolveBuildTurnRestoreRef({
        explicitRestoreFromSid: "version_1",
        buildSessionId: "build_existing",
        hasExistingRuntime: true,
        hasRestorableSnapshot: false,
      })
    ).toBe("version_1");
  });
});

describe("activeTurnRequestAction", () => {
  it("rejects a new user instruction instead of attaching it to an existing turn", () => {
    expect(activeTurnRequestAction("修复导航栏")).toBe("reject-new-message");
  });

  it("reconnects only restore requests that do not contain a new instruction", () => {
    expect(activeTurnRequestAction("")).toBe("reconnect-active-turn");
    expect(activeTurnRequestAction("   ")).toBe("reconnect-active-turn");
  });
});

describe("shouldReapOverlappingStudioTurn", () => {
  it("reaps Redis when the durable execution is already terminal", () => {
    expect(shouldReapOverlappingStudioTurn({ executionStatus: "FAILED" })).toBe(true);
    expect(shouldReapOverlappingStudioTurn({ executionStatus: "COMPLETED" })).toBe(false);
    expect(shouldReapOverlappingStudioTurn({ executionStatus: "CANCELLED" })).toBe(true);
    expect(shouldReapOverlappingStudioTurn({ executionStatus: "DELIVERED" })).toBe(true);
    expect(shouldReapOverlappingStudioTurn({ terminalEventId: "term_t_1" })).toBe(true);
    expect(shouldReapOverlappingStudioTurn({ redisLogHasTurnEnd: true })).toBe(true);
  });

  it("does not reap a genuinely running implementation", () => {
    expect(shouldReapOverlappingStudioTurn({ executionStatus: "IMPLEMENTING" })).toBe(false);
    expect(shouldReapOverlappingStudioTurn({ executionStatus: "FINALIZING" })).toBe(false);
    expect(shouldReapOverlappingStudioTurn({ executionStatus: "AWAITING_RUNTIME" })).toBe(false);
    expect(shouldReapOverlappingStudioTurn({})).toBe(false);
  });

  it("detects a published turn_completed in the Redis log", () => {
    expect(
      redisLogHasTurnEnd([{ data: { type: "tool_result", turnId: "t_1" } }, { data: { type: "turn_completed", turnId: "t_1", __turnEnd: true } }], "t_1")
    ).toBe(true);
    expect(redisLogHasTurnEnd([{ data: { type: "turn_completed", turnId: "t_other", __turnEnd: true } }], "t_1")).toBe(false);
  });
});

describe("resolveStudioTerminalStatus", () => {
  const build = { status: "completed", requiresSnapshot: true, delivered: false } as const;
  it("never promotes writes or verification failures into a successful delivery", () => {
    expect(hasStudioTurnSourceWrite([{ path: "app/page.tsx" }])).toBe(true);
    expect(hasStudioTurnSourceWrite([{ path: "tsconfig.tsbuildinfo" }])).toBe(false);
    expect(resolveStudioTerminalStatus(build)).toBe("failed");
    expect(resolveStudioTerminalStatus({ ...build, error: "Render verification did not pass" })).toBe("failed");
    expect(resolveStudioTerminalStatus({ ...build, status: "failed", delivered: true })).toBe("failed");
  });
  it("allows saved, verified builds and read-only answers", () => {
    expect(resolveStudioTerminalStatus({ ...build, delivered: true })).toBe("completed");
    expect(resolveStudioTerminalStatus({ ...build, requiresSnapshot: false })).toBe("completed");
  });
  it("does not override a user cancellation", () => {
    expect(resolveStudioTerminalStatus({ ...build, status: "cancelled", error: "stopped" })).toBe("cancelled");
  });
});

describe("completeStudioDraftAfterPersistence", () => {
  it("emits persisted state before the completed terminal state", async () => {
    const events: string[] = [];

    await completeStudioDraftAfterPersistence({
      persist: async () => {
        events.push("persist");
        return { snapshotId: "snap_1" };
      },
      onPersisted: () => events.push("persisted-event"),
      onCompleted: () => events.push("completed-event"),
    });

    expect(events).toEqual(["persist", "persisted-event", "completed-event"]);
  });

  it("never emits Completed when source persistence fails", async () => {
    const onPersisted = vi.fn();
    const onCompleted = vi.fn();

    await expect(
      completeStudioDraftAfterPersistence({
        persist: async () => {
          throw new Error("snapshot unavailable");
        },
        onPersisted,
        onCompleted,
      })
    ).rejects.toThrow("snapshot unavailable");

    expect(onPersisted).not.toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
  });
});
