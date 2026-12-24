import { describe, expect, it } from "vitest";

import { shouldIncrementTurnOnSettle, studioTerminalErrorCode, type TurnOutcome } from "@/modules/app/studio-turn-settlement";

describe("shouldIncrementTurnOnSettle", () => {
  it("backfills a failed turn that never incremented", () => {
    expect(shouldIncrementTurnOnSettle({ status: "failed", hasSession: true, alreadyIncremented: false })).toBe(true);
  });

  it("never double-increments", () => {
    expect(shouldIncrementTurnOnSettle({ status: "failed", hasSession: true, alreadyIncremented: true })).toBe(false);
  });

  it("skips cancelled turns even when a session exists", () => {
    expect(shouldIncrementTurnOnSettle({ status: "cancelled", hasSession: true, alreadyIncremented: false })).toBe(false);
  });

  it("skips completed turns so existing exits remain the increment owner", () => {
    expect(shouldIncrementTurnOnSettle({ status: "completed", hasSession: true, alreadyIncremented: false })).toBe(false);
  });

  it("skips failures before a session exists", () => {
    expect(shouldIncrementTurnOnSettle({ status: "failed", hasSession: false, alreadyIncremented: false })).toBe(false);
  });
});

describe("studioTerminalErrorCode", () => {
  it("defaults failed outcomes to STUDIO_RUN_FAILED", () => {
    const outcome: TurnOutcome = { status: "failed", stage: "fallback", code: "STUDIO_RUN_FAILED", cause: "x" };
    expect(studioTerminalErrorCode(outcome)).toBe("STUDIO_RUN_FAILED");
    expect(studioTerminalErrorCode(outcome, "MODEL_PROVIDER_UNAVAILABLE")).toBe("MODEL_PROVIDER_UNAVAILABLE");
  });
});
