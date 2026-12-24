import { describe, expect, it, vi } from "vitest";

import { runCancellableStudioSandboxCommand } from "@/lib/claude-sdk-runner";

describe("runCancellableStudioSandboxCommand", () => {
  it("kills the tagged E2B process and rejects as cancellation without waiting for the shell", async () => {
    let cancelled = false;
    let releaseCommand!: () => void;
    const commandPending = new Promise<void>((resolve) => {
      releaseCommand = resolve;
    });
    const run = vi.fn(async (command: string) => {
      if (command.includes("pkill -f")) return { exitCode: 0, stdout: "", stderr: "" };
      await commandPending;
      return { exitCode: 0, stdout: "late", stderr: "" };
    });

    const pending = runCancellableStudioSandboxCommand(
      { commands: { run } } as never,
      "sleep 999",
      { timeoutMs: 30_000, requestTimeoutMs: 35_000 },
      async () => cancelled,
      { pollIntervalMs: 1, processTag: "atoms-studio-tool-test" }
    );
    cancelled = true;

    await expect(pending).rejects.toMatchObject({ reason: "cancelled" });
    expect(run).toHaveBeenCalledWith(expect.stringContaining("atoms-studio-tool-test"), expect.any(Object));
    expect(run).toHaveBeenCalledWith(expect.stringContaining("pkill -f"), expect.any(Object));
    releaseCommand();
  });
});
