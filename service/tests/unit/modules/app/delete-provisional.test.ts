import { expect, it, vi } from "vitest";
import { killRuntimeForAppDelete } from "@/modules/app/build/app-removal";
import { getActiveTurn, requestTurnCancellation } from "@/lib/session-events";

vi.mock("@/lib/session-events", () => ({ getActiveTurn: vi.fn(), requestTurnCancellation: vi.fn() }));
vi.mock("@/lib/e2b-sessions", () => ({ getSession: async () => null }));

it("signals the pending planner even before the runtime has a sandbox", async () => {
  vi.mocked(getActiveTurn).mockResolvedValueOnce({ turnId: "waiting" } as never).mockResolvedValueOnce(null);
  const refs = { assertRuntimeOwner: vi.fn() };
  const owner = { id: "owner" };
  await killRuntimeForAppDelete({ refs } as never, "pending", owner, "project");
  expect(refs.assertRuntimeOwner).toHaveBeenCalledWith(owner, "pending", null);
  await killRuntimeForAppDelete({ refs } as never, "idle", owner, "project");
  expect(requestTurnCancellation).toHaveBeenCalledExactlyOnceWith("pending", "waiting");
});

it("checks the owner before cancelling another visitor's pending work", async () => {
  const refs = { assertRuntimeOwner: vi.fn().mockRejectedValue(new Error("forbidden")) };
  vi.mocked(requestTurnCancellation).mockClear();
  await expect(killRuntimeForAppDelete({ refs } as never, "pending", { id: "other" }, "project")).rejects.toThrow("forbidden");
  expect(requestTurnCancellation).not.toHaveBeenCalled();
});
