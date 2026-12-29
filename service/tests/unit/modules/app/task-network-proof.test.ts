import { describe, expect, it, vi } from "vitest";
import { taskProofArgs, missingTaskActions, type TaskActions } from "@/modules/app/task-action-proof";
import { TASK_NETWORK_PROBE_SOURCE } from "@/modules/app/browser-probe-task-network";

const flags: TaskActions = { edit: false, clearCompleted: false, networkRecovery: true };

function evidence() {
  return {
    taskNetwork: {
      passed: true,
      adds: 1,
      cases: ["open", "checked", "checked", "removed"].map((server, i) => ({
        action: i < 2 ? "toggle" : "delete",
        commit: i % 2 === 1,
        writes: 1,
        forwarded: i % 2,
        failedReads: 1,
        recoveryReads: 1,
        falseSuccess: false,
        uiMatches: true,
        versionDelta: i === 3 ? null : i % 2,
        server,
      })),
    },
  };
}

describe("approved task network recovery", () => {
  it("does not change existing gates without a server-issued network requirement", () => {
    expect(taskProofArgs()).toBe("");
    const old = { edit: true, clearCompleted: true };
    expect(taskProofArgs(old)).toBe(" --verify-task-edit --verify-task-clear");
    expect(missingTaskActions(old, { taskActions: old })).toEqual([]);
    expect(missingTaskActions(old, evidence())).toHaveLength(2);
    expect(taskProofArgs(flags)).toBe(" --verify-task-network");
  });

  it("requires independent recovery evidence, not a named interaction or a flag", () => {
    expect(missingTaskActions(flags, undefined)).toHaveLength(1);
    expect(missingTaskActions(flags, { interactions: [{ name: "network", ok: true }], taskActions: flags })).toHaveLength(1);
    expect(missingTaskActions(flags, { taskNetwork: { passed: true, adds: 1, cases: [{}, {}, {}, {}] } })).toHaveLength(1);
    expect(missingTaskActions(flags, evidence())).toEqual([]);
  });

  it.each([
    { failedReads: 0 }, { recoveryReads: 0 }, { forwarded: 0 }, { writes: 2 },
    { uiMatches: false }, { falseSuccess: true }, { versionDelta: 2 }, { server: "open" },
  ])("rejects invalid lost-reply evidence %#", change => {
    const replay = evidence();
    Object.assign(replay.taskNetwork.cases[1], change);
    expect(missingTaskActions(flags, replay)).toHaveLength(1);
  });

  it("rejects any extra creation and preserves the other gates", () => {
    const replay = evidence();
    replay.taskNetwork.adds = 2;
    expect(missingTaskActions({ ...flags, edit: true, clearCompleted: true }, replay)).toHaveLength(3);
  });

  it("refuses to install fault routes on the user preview or an unrelated origin", async () => {
    const check = new Function("isolated", "previewUrl", TASK_NETWORK_PROBE_SOURCE + "\nreturn checkTaskNetwork;");
    const browser = { newContext: vi.fn() };
    const own = "http://127.0.0.1:3344";
    const other = "http://127.0.0.1:3345";
    await expect(check(null, other)(browser, own)).rejects.toThrow(/isolated workspace/);
    await expect(check({ origin: own }, own)(browser, own)).rejects.toThrow(/isolated workspace/);
    await expect(check({ origin: own }, other)(browser, "http://127.0.0.1:3346")).rejects.toThrow(/isolated workspace/);
    expect(browser.newContext).not.toHaveBeenCalled();
  });
});
