import { expect, it, vi } from "vitest";
import { killRuntimeForAppDelete } from "@/modules/app/build/app-removal";
import { getActiveTurn, requestTurnCancellation } from "@/lib/session-events";

vi.mock("@/lib/session-events", () => ({ getActiveTurn: vi.fn(), requestTurnCancellation: vi.fn() }));
vi.mock("@/lib/e2b-sessions", () => ({ getSession: async () => null }));

it("signals the pending planner even before the runtime has a sandbox", async () => {
  vi.mocked(getActiveTurn).mockResolvedValueOnce({ turnId: "waiting" } as never).mockResolvedValueOnce(null);
  await killRuntimeForAppDelete({} as never, "pending");
  await killRuntimeForAppDelete({} as never, "idle");
  expect(requestTurnCancellation).toHaveBeenCalledExactlyOnceWith("pending", "waiting");
});
