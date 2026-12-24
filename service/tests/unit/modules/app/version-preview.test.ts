import "reflect-metadata";
import { NotFoundException } from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import Redis from "ioredis-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { IS_PUBLIC_KEY } from "@/common/decorators/public.decorator";
import { VersionPreviewController } from "@/modules/app/version-preview.controller";
import { VersionPreviewService } from "@/modules/app/version-preview.service";

const cloud = vi.hoisted(() => ({ create: vi.fn(), redis: vi.fn() }));
vi.mock("e2b", () => ({ Sandbox: { create: cloud.create } }));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: cloud.redis }));
vi.mock("@/modules/app/version-access.service", () => ({ VersionAccessService: class {} }));

const visitor = { id: "visitor-test" };
const token = "test-share-secret";
const archive = gzipSync("simulated snapshot");
const access = {
  ownedArchive: vi.fn(async () => archive),
  sharedArchive: vi.fn(async () => archive),
};
const config = { get: (key: string) => ({ E2B_API_KEY: "test-credential", E2B_TEMPLATE_ID: "test-template" })[key] };
function service() {
  return new VersionPreviewService(access as never, config as never);
}
function vm(name = "preview") {
  return {
    files: { write: vi.fn(async () => undefined), read: vi.fn(async () => "root") },
    commands: {
      run: vi.fn(async (command: string, _options: unknown) => {
        const stdout = command.includes("/dev/tcp/") ? "OPEN" : command.includes("curl ") ? "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>" : "";
        return { stdout, exitCode: 0 };
      }),
    },
    updateNetwork: vi.fn(async () => undefined),
    getHost: vi.fn(() => "3000-" + name + ".e2b.app"),
    kill: vi.fn(async () => true),
  };
}
const redis = new Redis();
const signal = new AbortController().signal;
beforeEach(() => {
  vi.clearAllMocks();
  cloud.redis.mockReturnValue(redis);
  cloud.create.mockImplementation(async () => vm());
});
afterEach(async () => {
  await redis.flushall();
});

describe("read-only version preview", () => {
  it("keeps both routes inside the visitor guard and verifies access before allocating resources", async () => {
    const routes = VersionPreviewController.prototype;
    expect(Reflect.getMetadata(PATH_METADATA, routes.owned)).toEqual("app/:id/versions/:versionId/preview");
    expect(Reflect.getMetadata(PATH_METADATA, routes.shared)).toEqual("share/:token/preview");
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, routes.shared)).toBeUndefined();
    access.ownedArchive.mockRejectedValueOnce(new NotFoundException());
    access.sharedArchive.mockRejectedValueOnce(new NotFoundException());
    await expect(service().owned("a", "v", visitor, signal)).rejects.toMatchObject({ status: 404 });
    await expect(service().shared(token, visitor, signal)).rejects.toMatchObject({ status: 404 });
    expect(cloud.create).not.toHaveBeenCalled();
    expect(cloud.redis).not.toHaveBeenCalled();
  });

  it("uses a distinct production VM for each view and returns only the ready URL", async () => {
    const a = vm("one"),
      b = vm("two");
    cloud.create.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    await expect(service().owned("app", "v2", visitor, signal)).resolves.toEqual({ previewUrl: "https://3000-one.e2b.app" });
    await expect(service().shared(token, visitor, signal)).resolves.toEqual({ previewUrl: "https://3000-two.e2b.app" });
    expect(access.ownedArchive).toHaveBeenCalledWith("app", "v2", visitor);
    expect(access.sharedArchive).toHaveBeenCalledWith(token);
    expect(cloud.create).toHaveBeenCalledTimes(2);
    expect(cloud.create).toHaveBeenCalledWith(
      "test-template",
      expect.objectContaining({
        envs: {},
        timeoutMs: 480_000,
        lifecycle: { onTimeout: "kill" },
        network: { allowOut: ["registry.npmjs.org"], denyOut: ["0.0.0.0/0"] },
      })
    );
    const commands = JSON.stringify(a.commands.run.mock.calls);
    expect(commands).toContain("--ignore-scripts");
    expect(commands).toContain("node server.js");
    expect(commands).toContain("vite.js build --config frontend/vite.config.ts");
    expect(commands).toContain("tsc -p backend/tsconfig.json");
    expect(commands).toContain("backend/dist/index.js");
    expect(commands).toContain(".next/standalone/server.js");
    expect(commands).toContain("pglite:///tmp/atoms-preview-db");
    expect(commands).not.toMatch(/test-credential|test-share-secret|next dev|OPENROUTER/);
    expect(a.updateNetwork).toHaveBeenCalledWith({ allowInternetAccess: false }, expect.anything());
    expect(a.updateNetwork.mock.invocationCallOrder[0]).toBeLessThan(a.commands.run.mock.invocationCallOrder[1]);
    expect(a.files.write).toHaveBeenCalledTimes(1);
    expect(a.kill).not.toHaveBeenCalled();
    const keys = await redis.keys("*");
    expect(keys).toHaveLength(4);
    for (const key of keys) {
      expect(key).toMatch(/^atoms:version-preview:/);
      expect(key).not.toMatch(/visitor-test|test-share-secret/);
      expect(await redis.pttl(key)).toBeGreaterThan(480_000);
    }
  });

  it("enforces per-visitor and global concurrency across service instances", async () => {
    const views = (id: string) => Promise.allSettled(Array.from({ length: 4 }, () => service().shared(token, { id }, signal)));
    for (const id of ["a", "b"]) {
      expect((await views(id)).filter((r) => r.status === "fulfilled")).toHaveLength(3);
    }
    await expect(service().shared(token, { id: "c" }, signal)).rejects.toMatchObject({ status: 429 });
    expect(cloud.create).toHaveBeenCalledTimes(6);
  });

  it("destroys failed VMs, suppresses provider details and rejects unexpected hosts", async () => {
    const a = vm(),
      b = vm();
    a.updateNetwork.mockRejectedValueOnce(Error("private service detail"));
    b.getHost.mockReturnValue("unexpected.invalid");
    cloud.create.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    for (const box of [a, b]) {
      const result = await service()
        .shared(token, visitor, signal)
        .catch((error) => error);
      expect(result).toMatchObject({ status: 503 });
      expect(JSON.stringify(result)).not.toContain("private service detail");
      expect(box.kill).toHaveBeenCalledOnce();
      expect(await redis.keys("*")).toEqual([]);
    }
  });

  it("refuses invalid archives and kills a VM if the client left while it was being created", async () => {
    access.sharedArchive.mockResolvedValueOnce(Buffer.from("invalid"));
    await expect(service().shared(token, visitor, signal)).rejects.toMatchObject({ status: 422 });
    expect(cloud.create).not.toHaveBeenCalled();
    const controller = new AbortController(),
      box = vm();
    cloud.create.mockImplementationOnce(async () => {
      controller.abort();
      return box;
    });
    await expect(service().shared(token, visitor, controller.signal)).rejects.toMatchObject({ status: 408 });
    expect(box.kill).toHaveBeenCalledOnce();
    expect(box.files.write).not.toHaveBeenCalled();
  });
});
