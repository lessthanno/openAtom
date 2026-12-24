import "./studio-restore.setup";
import { HttpException } from "@nestjs/common";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import { StudioPreviewService } from "@/modules/app/studio-preview.service";
import { AppBuildController } from "@/modules/app/app.controller";
import { createStudioServices } from "../../../helpers/studio-services";

describe("AppBuildController preview runtime lifecycle", () => {
  it("restores Preview through the dedicated JSON operation instead of the build SSE endpoint", async () => {
    const restoreRuntime = vi.fn().mockResolvedValue({
      sessionId: "s_runtime",
      sandboxId: "sbx_runtime",
      previewUrl: "https://3000-runtime.e2b.app",
      state: "active",
      restoredFromSnapshot: true,
    });
    const controller = new AppBuildController({} as never, { restoreRuntime } as never, {} as never, {} as never);
    const user = { id: "user_1" } as never;

    await expect(
      controller.restoreRuntime(user, "build_1", { restoreFromSid: "build_1" } as never, { headers: {} } as never, {} as never)
    ).resolves.toMatchObject({
      sessionId: "s_runtime",
      state: "active",
    });
    expect(restoreRuntime).toHaveBeenCalledWith("build_1", { restoreFromSid: "build_1" }, { user });
  });

  it("negotiates a separate Preview stream without starting a build", () => {
    const stream = new Readable({ read() {} });
    const headers = { "Content-Type": "text/event-stream" };
    const restoreRuntimeSse = vi.fn(() => ({ stream, headers }));
    const controller = new AppBuildController({} as never, { restoreRuntimeSse } as never, {} as never, {} as never);
    const user = { id: "owner" } as never;
    const reply = { hijack: vi.fn(), raw: { writeHead: vi.fn(), on: vi.fn(), write: vi.fn(), end: vi.fn() } };
    expect(controller.restoreRuntime(user, "build_1", {} as never, { headers: { accept: "text/event-stream" } } as never, reply as never)).toBe(reply);
    expect(restoreRuntimeSse).toHaveBeenCalledWith("build_1", {}, { user });
    expect(reply.hijack).toHaveBeenCalledOnce();
    stream.emit("data", "data: progress\n\n");
    stream.emit("end");
    expect(reply.raw.write).toHaveBeenCalledWith("data: progress\n\n");
    expect(reply.raw.end).toHaveBeenCalledOnce();
  });

  it("emits real restore callbacks in order before the verified result", async () => {
    const user = { id: "owner" } as never;
    const data = { sessionId: "runtime", previewUrl: "https://3000-test.e2b.app", state: "active" };
    const restoreRuntime = vi.fn(async (_id, _body, opts) => {
      expect(opts.user).toBe(user);
      opts.onPhase("connecting-sandbox");
      opts.onPhase("restoring-source");
      opts.onPhase("starting-preview");
      return data;
    });
    const service = Object.assign(Object.create(StudioPreviewService.prototype), { restoreRuntime }) as AppBuildService;
    const { stream } = service.restoreRuntimeSse("build_1", {}, { user });
    let wire = "";
    for await (const chunk of stream) wire += chunk;
    const events = wire
      .split("\n\n")
      .filter((block) => block.startsWith("data: {"))
      .map((block) => JSON.parse(block.slice(6)));
    expect(events).toEqual([
      { type: "preview_phase", phase: "connecting-sandbox" },
      { type: "preview_phase", phase: "restoring-source" },
      { type: "preview_phase", phase: "starting-preview" },
      { type: "restore_result", status: 200, data },
    ]);
    expect(restoreRuntime).toHaveBeenCalledOnce();
  });

  it.each([403, 409, 500])("keeps failure codes and stages without leaking raw errors (%s)", async (status) => {
    const restoreRuntime = vi.fn(async (_id, _body, opts) => {
      opts.onPhase("starting-preview");
      throw new HttpException({ code: "PREVIEW_RESTORE_IN_PROGRESS", message: "secret raw provider output" }, status);
    });
    const service = Object.assign(Object.create(StudioPreviewService.prototype), { restoreRuntime }) as AppBuildService;
    const { stream } = service.restoreRuntimeSse("build_1", {}, { user: { id: "owner" } as never });
    let wire = "";
    for await (const chunk of stream) wire += chunk;
    expect(wire).toContain('"type":"restore_error"');
    expect(wire).toContain('"stage":"starting-preview"');
    expect(wire).toContain(`"status":${status}`);
    expect(wire).not.toContain("secret raw provider output");
    expect(wire).not.toContain("restore_result");
  });
});

describe("AppBuildService build/Preview boundary", () => {
  it("rejects legacy restore-only build calls before opening task SSE", async () => {
    const service = createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn() } as never);

    await expect(
      service.buildSse(
        {
          message: "",
          restoreFromSid: "build_1",
          buildSessionId: "build_1",
        },
        { userId: "user_1" }
      )
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: "PREVIEW_RESTORE_ENDPOINT_REQUIRED",
      },
    });
  });
});
