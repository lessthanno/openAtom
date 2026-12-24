import "./studio-restore.setup";
import { describe, expect, it, vi } from "vitest";

import Redis from "ioredis-mock";
import { studioRuntimeLeaseKey } from "@/modules/app/studio-runtime-lease";
import { getTurnStatusEnvelope } from "@/lib/session-events";
import { Sandbox } from "e2b";
import { createStudioServices } from "../../../helpers/studio-services";

const redis = new Redis();
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => redis }));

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
          guidance: "No saved source snapshot exists. Rebuild the app from the saved conversation.",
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

  it.each(["active", "restoring"])("restarts a closed port only outside snapshot restore (%s)", async (state) => {
    const oldSession = {
      sessionId: "runtime_1",
      sandboxId: "sbx_old",
      previewUrl: "https://old-preview.e2b.app",
      workDir: "/home/user/app",
      state,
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
    const key = studioRuntimeLeaseKey("user_1", "build_1");
    if (state === "restoring") await redis.set(key, "preview:active");
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const restart = vi.spyOn(service as never, "restartPreviewServerAfterPublishBuild").mockReturnValue(pending);
    vi.mocked(Sandbox.connect).mockResolvedValue({
      commands: {
        run: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "CLOSED", stderr: "" }),
      },
    } as never);
    const restoreRuntime = vi.spyOn(service, "restoreRuntime");

    const status = await service.status("build_1", { user: { id: "user_1" } as never });

    expect(status).toMatchObject({ sandboxId: "sbx_old", previewUrl: state === "active" ? oldSession.previewUrl : null, state: "starting-preview" });
    if (state === "restoring") {
      await redis.del(key);
      vi.spyOn(service as never, "findRestorableSnapshotId").mockResolvedValue("saved");
      await expect(service.status("build_1", { user: { id: "user_1" } as never })).resolves.toMatchObject({
        state: "stale",
        nextAction: "RESTORE_SNAPSHOT",
      });
      expect(restart).not.toHaveBeenCalled();
    } else {
      await service.status("build_1", { user: { id: "user_1" } as never });
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    }
    finish();
    await vi.waitFor(async () => expect(await redis.exists("atoms:preview-restart:sbx_old")).toBe(0));
    expect(restoreRuntime).not.toHaveBeenCalled();
  });
});
