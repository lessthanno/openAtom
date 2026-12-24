import { expect, it, vi } from "vitest";
import { releaseToFly } from "@/modules/app/publish/release-to-fly";
import { StudioPreviewRuntimeService } from "@/modules/app/studio-preview-runtime.service";

const fakes = vi.hoisted(() => ({
  ips: vi.fn(), volume: vi.fn(), create: vi.fn(), remove: vi.fn(), verify: vi.fn(), exists: vi.fn(),
}));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => ({ exists: fakes.exists }) }));
vi.mock("@/modules/app/publish/teardown", () => ({ destroyFlyApp: fakes.remove }));
vi.mock("@/lib/fly-cli", () => ({
  createFlyCli: vi.fn(), createFlyBuildContext: async () => null, ensureFlyApp: fakes.create,
  ensurePublicAddresses: fakes.ips, ensureDataVolume: fakes.volume, deployToFly: vi.fn(),
}));
vi.mock("@/lib/fly-deploy", () => ({
  extractPublicReadinessPathsFromDeliveryManifest: () => ["/"], waitForPublicDeploymentReady: fakes.verify,
}));
it.each([
  ["created", true, 1], ["existing", true, 0], ["existing", false, 0], ["created", false, 0],
] as const)("only cleans up a newly allocated first release on readiness failure (%s, first=%s)", async (created, isFirstDeploy, count) => {
  fakes.remove.mockClear().mockResolvedValue({ ok: true });
  fakes.create.mockResolvedValue(created);
  fakes.verify.mockRejectedValue(new Error("timeout"));
  const send = vi.fn();
  const url = await releaseToFly({
    resources: { log: { error: vi.fn() } }, session: {}, sandbox: { files: { read: async () => "" }, commands: { run: async () => ({}) } },
    deployLog: vi.fn(), send, isFirstDeploy, signal: new AbortController().signal, flyAppName: "demo", deployEnv: {},
  } as never);
  expect(url).toBeUndefined();
  expect(send).toHaveBeenCalledWith({ error: expect.stringContaining("not confirmed") });
  expect(fakes.remove).toHaveBeenCalledTimes(count);
});

it("does not run recovery during a pause owned by the active publish", async () => {
  fakes.exists.mockResolvedValue(1);
  const runtime = new StudioPreviewRuntimeService({} as never);
  const run = vi.fn();
  expect(await runtime.restorePreviewIfDeployIdle({ sessionId: "demo" } as never, { commands: { run } } as never)).toBe(true);
  expect(run).not.toHaveBeenCalled();
});

it("does not fail a build or retry the optional import log when that read times out", async () => {
  const runtime = new StudioPreviewRuntimeService({} as never);
  const run = vi.fn().mockRejectedValue(new Error("[deadline_exceeded]"));
  await runtime.autoInstallMissingDepsFromNextLog({ commands: { run } } as never, {} as never, vi.fn());
  expect(run).toHaveBeenCalledOnce();
});

it("overlaps independent allocations but waits for both before first-release cleanup", async () => {
  fakes.create.mockResolvedValue("created");
  fakes.remove.mockClear().mockResolvedValue({ ok: true });
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  fakes.ips.mockRejectedValueOnce(new Error("address unavailable"));
  fakes.volume.mockClear().mockReturnValueOnce(pending);
  const release = releaseToFly({
    resources: { log: { error: vi.fn() } }, session: {}, sandbox: { files: { read: async () => "" }, commands: { run: async () => ({}) } },
    deployLog: vi.fn(), send: vi.fn(), isFirstDeploy: true, signal: new AbortController().signal, flyAppName: "demo", deployEnv: {},
  } as never);
  await vi.waitFor(() => expect(fakes.volume).toHaveBeenCalledOnce());
  expect(fakes.remove).not.toHaveBeenCalled();
  finish();
  await release;
  expect(fakes.remove).toHaveBeenCalledOnce();
});
