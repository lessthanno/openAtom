import "./studio-restore.setup";
import { Sandbox } from "e2b";
import { it, expect, vi } from "vitest";
import { openTurnWorkspace } from "@/modules/app/turn/open-workspace";
import type { TurnContext } from "@/modules/app/turn/turn-context";

function edit(bound = true) {
  return {
    params: { message: "Edit the heading" }, result: {}, env: {},
    current: { session: bound ? { sandboxId: "previous", sessionId: "runtime" } : null },
    restoreFromSid: bound ? null : "saved", runtimeSessionId: "runtime",
    turnId: "turn", emit: { phase: vi.fn() },
  } as unknown as TurnContext;
}

it("checks the same sandbox and stops an edit on confirmed loss", async () => {
  const ctx = edit();
  vi.mocked(Sandbox.connect).mockRejectedValue(new Error("Sandbox not found"));
  vi.mocked(Sandbox.getInfo).mockRejectedValue(new Error("Sandbox not found"));
  await openTurnWorkspace(ctx);
  expect(Sandbox.getInfo).toHaveBeenCalledWith("previous", expect.anything());
  expect(ctx.result.errorCode).toBe("STUDIO_RUNTIME_INTERRUPTED");
  expect(Sandbox.create).not.toHaveBeenCalled();
});

it("does not allocate on an inconclusive lookup", async () => {
  vi.mocked(Sandbox.connect).mockRejectedValue(new Error("Sandbox not found"));
  vi.mocked(Sandbox.getInfo).mockRejectedValue(new Error("timeout"));
  await expect(openTurnWorkspace(edit())).rejects.toThrow("timeout");
  expect(Sandbox.create).not.toHaveBeenCalled();
});

it("does not substitute a source-only environment when a saved project has no binding", async () => {
  const ctx = edit(false);
  await openTurnWorkspace(ctx);
  expect(ctx.result.errorCode).toBe("STUDIO_RUNTIME_INTERRUPTED");
  expect(Sandbox.create).not.toHaveBeenCalled();
});
