import { describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("child_process", () => ({ spawn: spawnMock }));

describe("runClaude CLI cancellation", () => {
  it("does not spawn Claude when the turn was already stopped", async () => {
    const { runClaude } = await import("../src/llm/claude-cli");
    const consume = async () => {
      for await (const _event of runClaude("hello", "system", { isCancellationRequested: async () => true })) {
        // A stopped turn must reject before booting a child process.
      }
    };

    await expect(consume()).rejects.toMatchObject({ reason: "cancelled" });
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
