import "./studio-restore.setup";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import { AppBuildController } from "@/modules/app/app.controller";
import { guardStudioCompletionFinalization, studioBuildSseHeaders } from "@/modules/app/studio-turn-support";

describe("Studio build SSE identity headers", () => {
  it("binds the runtime session and turn identity in response headers", () => {
    expect(studioBuildSseHeaders("runtime_1", "turn_1")).toMatchObject({
      "X-Session-Id": "runtime_1",
      "X-Turn-Id": "turn_1",
    });
  });

  it("lets the controller preserve X-Turn-Id on the HTTP response", async () => {
    const service = {
      buildSse: vi.fn().mockResolvedValue({
        stream: Readable.from([]),
        headers: studioBuildSseHeaders("runtime_1", "turn_1"),
      }),
    };
    const writeHead = vi.fn();
    const raw = {
      writeHead,
      on: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    };
    const controller = new AppBuildController(service as never, service as never, service as never, service as never);

    await controller.build({ id: "user_1", externalUserId: null } as never, { message: "Build it" } as never, { raw } as never);

    expect(writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ "X-Turn-Id": "turn_1" }));
  });
});

describe("Studio completion cancellation race", () => {
  it("lets Stop terminalize the execution before archive or agentDone side effects", async () => {
    const persistCancelled = vi.fn().mockResolvedValue(true);
    const archive = vi.fn();
    const agentDone = vi.fn();

    const mayFinalize = await guardStudioCompletionFinalization(vi.fn().mockResolvedValue(true), persistCancelled, vi.fn().mockResolvedValue("unavailable"));
    if (mayFinalize) {
      archive();
      agentDone();
    }

    expect(mayFinalize).toBe(false);
    expect(persistCancelled).toHaveBeenCalledTimes(1);
    expect(archive).not.toHaveBeenCalled();
    expect(agentDone).not.toHaveBeenCalled();
  });

  it("suppresses finalization when Stop wins atomically after the initial guard", async () => {
    const persistCancelled = vi.fn().mockResolvedValue(true);
    const archive = vi.fn();
    const agentDone = vi.fn();
    const claimFinalization = vi.fn(async () => {
      return "cancelled" as const;
    });

    const mayFinalize = await guardStudioCompletionFinalization(vi.fn().mockResolvedValue(false), persistCancelled, claimFinalization);
    if (mayFinalize) {
      archive();
      agentDone();
    }

    expect(claimFinalization).toHaveBeenCalledTimes(1);
    expect(persistCancelled).toHaveBeenCalledTimes(1);
    expect(archive).not.toHaveBeenCalled();
    expect(agentDone).not.toHaveBeenCalled();
  });

  it("closes the guard-to-claim race when a concurrent Stop wins the terminal CAS", async () => {
    let status: "COMPLETED" | "CANCELLED" | "FINALIZING" = "COMPLETED";
    let releaseClaim!: () => void;
    let reportClaimStarted!: () => void;
    const claimStarted = new Promise<void>((resolve) => {
      reportClaimStarted = resolve;
    });
    const claimMayContinue = new Promise<void>((resolve) => {
      releaseClaim = resolve;
    });
    const persistCancelled = vi.fn(async () => {
      if (status === "COMPLETED") status = "CANCELLED";
      return status === "CANCELLED";
    });
    const claimFinalization = vi.fn(async () => {
      reportClaimStarted();
      await claimMayContinue;
      if (status === "COMPLETED") {
        status = "FINALIZING";
        return "claimed" as const;
      }
      return status === "CANCELLED" ? ("cancelled" as const) : ("unavailable" as const);
    });

    const mayFinalizePromise = guardStudioCompletionFinalization(vi.fn().mockResolvedValue(false), persistCancelled, claimFinalization);
    await claimStarted;
    await persistCancelled();
    releaseClaim();

    await expect(mayFinalizePromise).resolves.toBe(false);
    expect(status).toBe("CANCELLED");
  });
});
