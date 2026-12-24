import "./studio-restore.setup";
import { describe, expect, it, vi } from "vitest";

import { getTurnStatusEnvelope } from "@/lib/session-events";
import { Sandbox } from "e2b";
import { createStudioServices } from "../../../helpers/studio-services";

describe("AppBuildService runtime status errors", () => {
  it("keeps a preallocated first build in starting state before its E2B session is attached", async () => {
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn() } as never);
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "build_1",
      sessionId: "runtime_pending",
      session: null,
      buildSessionId: "build_1",
    });
    vi.mocked(getTurnStatusEnvelope).mockResolvedValue({
      activeTurn: true,
      activeTurnId: "turn_1",
      activeTurnStartedAt: 123_456,
      cancelling: false,
      cancellingTurnId: null,
    });

    await expect(service.status("build_1", { user: { id: "user_1" } as never })).resolves.toMatchObject({
      sessionId: "runtime_pending",
      previewUrl: null,
      state: "starting-preview",
      activeTurn: true,
      activeTurnId: "turn_1",
      activeTurnStartedAt: 123_456,
    });
  });

  it("returns a stable, actionable error when the app runtime no longer exists", async () => {
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn() } as never);
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "app_1",
      sessionId: "runtime_1",
      session: null,
      buildSessionId: "app_1",
    });
    vi.spyOn(service as never, "findRestorableSnapshotId").mockResolvedValue(null);

    await expect(service.status("app_1")).rejects.toMatchObject({
      status: 404,
      response: {
        code: "APP_RUNTIME_NOT_FOUND",
        message: "No active runtime was found for this app. It may have expired or been closed.",
        details: {
          state: "expired",
          recoverable: false,
          nextAction: "REBUILD_FROM_CONVERSATION",
          guidance: "No saved source snapshot exists. Rebuild from the saved conversation to create a recoverable version.",
        },
      },
    });
  });

  it("offers snapshot restore only when durable source actually exists", async () => {
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn() } as never);
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "app_1",
      sessionId: "runtime_1",
      session: null,
      buildSessionId: "app_1",
    });
    vi.spyOn(service as never, "findRestorableSnapshotId").mockResolvedValue("snapshot_1");

    await expect(service.status("app_1")).rejects.toMatchObject({
      status: 404,
      response: {
        details: {
          recoverable: true,
          nextAction: "RESTORE_SNAPSHOT",
          guidance: "Restore the latest saved snapshot.",
        },
      },
    });
  });

  it("asks the client to restore when an authenticated owner has no runtime record", async () => {
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never);
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "build_1",
      sessionId: "runtime_old",
      session: null,
      buildSessionId: "build_1",
    });
    vi.spyOn(service as never, "findRestorableSnapshotId").mockResolvedValue("snapshot_1");
    const restoreRuntime = vi.spyOn(service, "restoreRuntime");

    await expect(service.status("build_1", { user: { id: "user_1" } as never })).rejects.toMatchObject({
      status: 404,
      response: {
        details: {
          state: "expired",
          recoverable: true,
          nextAction: "RESTORE_SNAPSHOT",
          guidance: "Restore the latest saved snapshot.",
        },
      },
    });
    expect(restoreRuntime).not.toHaveBeenCalled();
  });

  it("returns a restore hint when an authenticated owner's sandbox is unreachable", async () => {
    const oldSession = {
      sessionId: "runtime_1",
      sandboxId: "sbx_old",
      previewUrl: "https://old-preview.e2b.app",
      workDir: "/home/user/app",
      state: "active",
      turnCount: 2,
      createdAt: 10,
      lastActiveAt: 20,
    };
    const service = createStudioServices(
      {} as never,
      {
        get: vi.fn((key: string) => {
          if (key === "E2B_API_KEY") return "test-key";
          if (key === "E2B_TEMPLATE_ID") return "test-template";
          if (key === "ANTHROPIC_AUTH_TOKEN") return "test-token";
          return undefined;
        }),
      } as never,
      {} as never,
      {} as never,
      { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never
    );
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "build_1",
      sessionId: "runtime_1",
      session: oldSession,
      buildSessionId: "build_1",
    });
    vi.spyOn(service as never, "findRestorableSnapshotId").mockResolvedValue("snapshot_1");
    vi.mocked(Sandbox.connect).mockRejectedValue(new Error("SandboxNotFound"));
    const restoreRuntime = vi.spyOn(service, "restoreRuntime");

    const status = await service.status("build_1", { user: { id: "user_1" } as never });
    expect(status).toMatchObject({
      sandboxId: "sbx_old",
      previewUrl: "https://old-preview.e2b.app",
      state: "stale",
      error: "Sandbox is not reachable",
      recoverable: true,
      nextAction: "RESTORE_SNAPSHOT",
    });
    expect(restoreRuntime).not.toHaveBeenCalled();
  });

  it("restarts Preview in place when an authenticated owner's sandbox is alive but the port is closed", async () => {
    const oldSession = {
      sessionId: "runtime_1",
      sandboxId: "sbx_old",
      previewUrl: "https://old-preview.e2b.app",
      workDir: "/home/user/app",
      state: "active",
      turnCount: 2,
      createdAt: 10,
      lastActiveAt: 20,
    };
    const service = createStudioServices(
      {} as never,
      {
        get: vi.fn((key: string) => {
          if (key === "E2B_API_KEY") return "test-key";
          if (key === "E2B_TEMPLATE_ID") return "test-template";
          if (key === "ANTHROPIC_AUTH_TOKEN") return "test-token";
          return undefined;
        }),
      } as never,
      {} as never,
      {} as never,
      { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never
    );
    vi.spyOn(service as never, "resolveRuntimeSessionRef").mockResolvedValue({
      requestedRef: "build_1",
      sessionId: "runtime_1",
      session: oldSession,
      buildSessionId: "build_1",
    });
    vi.spyOn(service as never, "restorePreviewIfDeployIdle").mockResolvedValue(false);
    vi.spyOn(service as never, "restartPreviewServerAfterPublishBuild").mockResolvedValue(undefined);
    vi.mocked(Sandbox.connect).mockResolvedValue({
      commands: {
        run: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "CLOSED", stderr: "" }),
      },
    } as never);
    const restoreRuntime = vi.spyOn(service, "restoreRuntime");

    const status = await service.status("build_1", { user: { id: "user_1" } as never });

    expect(status).toMatchObject({ sandboxId: "sbx_old", previewUrl: "https://old-preview.e2b.app", state: "starting-preview" });
    expect(restoreRuntime).not.toHaveBeenCalled();
  });
});
