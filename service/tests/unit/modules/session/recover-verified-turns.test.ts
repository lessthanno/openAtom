import { expect, it, vi } from "vitest";
import { recoverVerifiedTurns } from "@/modules/session/recover-verified-turns";

const failed = { role: "assistant", turnId: "a", turnStatus: "failed", problem: { code: "STUDIO_VERIFICATION_FAILED" } };
const success = { turnId: "a", terminalStatus: "completed", summary: "Passed render verification.", source: { kind: "snapshot" } };

it("recovers only the turn with a matching delivered snapshot", async () => {
  const other = { ...failed, turnId: "b" };
  const read = vi.fn().mockResolvedValue([success, { ...success, turnId: "b", terminalStatus: "failed" }]);
  const result = await recoverVerifiedTurns([failed, other], read);
  expect(read).toHaveBeenCalledWith(["a", "b"]);
  expect(result).toEqual([{ role: "assistant", turnId: "a", turnStatus: "completed", content: success.summary, contentFinalized: true }, other]);
  expect(await recoverVerifiedTurns([failed], async () => [{ ...success, source: null }])).toEqual([failed]);
});

it("skips the journal on healthy and cancelled sessions", async () => {
  const read = vi.fn();
  const history = [{ ...failed, turnStatus: "cancelled" }, { role: "user" }];
  expect(await recoverVerifiedTurns(history, read)).toBe(history);
  expect(read).not.toHaveBeenCalled();
});
