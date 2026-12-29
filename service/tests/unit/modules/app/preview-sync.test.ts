import { beforeEach, expect, it, vi } from "vitest";
import { syncPreviewData } from "@/modules/app/preview/data-sync";
import { loadPreviewData } from "@/modules/app/preview/load-data";

const m = vi.hoisted(() => ({
  info: vi.fn(), connect: vi.fn(), run: vi.fn(), save: vi.fn(), resolve: vi.fn(),
  read: vi.fn(), release: vi.fn(), remove: vi.fn(), write: vi.fn(),
}));
vi.mock("e2b", () => ({ Sandbox: { getInfo: m.info, connect: m.connect } }));
vi.mock("@/lib/app-runtime", () => ({ loadAppRuntimeEnv: () => ({}) }));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => ({}) }));
vi.mock("@/modules/app/studio-runtime-lease", () => ({
  acquireStudioRuntimeLease: async () => ({ isCurrent: async () => true, release: m.release }),
}));
vi.mock("@/modules/app/preview/data-store", () => ({ savePreviewData: m.save }));
const session = { sandboxId: "one", sessionId: "s", state: "active", previewUrl: "https://one.example" };
const runtime = { buildSessionId: "id", session };
const box = { files: { read: m.read, write: m.write, remove: m.remove }, commands: { run: m.run } };
const sync = (url = session.previewUrl) => syncPreviewData({ prisma: {}, refs: { resolveRuntimeSessionRef: m.resolve } } as never,
  "id", { id: "user" } as never, { runtimeSessionId: "s", previewUrl: url });

beforeEach(() => {
  vi.resetAllMocks();
  m.resolve.mockResolvedValue(runtime);
  m.info.mockResolvedValue({ state: "running" });
  m.connect.mockResolvedValue(box);
  m.run.mockResolvedValue({ exitCode: 0 });
  m.read.mockResolvedValue(Buffer.from("fixture"));
  m.release.mockResolvedValue(true);
  m.remove.mockResolvedValue(undefined);
});

it("only backs up the bound preview and never returns the bytes", async () => {
  expect(await sync()).toEqual({ saved: true });
  expect(m.save).toHaveBeenCalledWith({}, "id", "user", "s", Buffer.from("fixture"));
  expect(m.remove).toHaveBeenCalled();
  expect(m.release).toHaveBeenCalled();
});
it("rejects a stale origin without touching E2B", async () => {
  await expect(sync("https://old.example")).rejects.toMatchObject({status:409});
  expect(m.info).not.toHaveBeenCalled();
});
it("does not wake a paused preview", async () => {
  m.info.mockResolvedValue({state:"paused"});
  await expect(sync()).rejects.toMatchObject({status:503});
  expect(m.connect).not.toHaveBeenCalled();
});
it.each([false, true])("rejects stale transfers before committing after a VM change (during dump=%s)", async duringDump => {
  m.resolve.mockResolvedValueOnce(runtime);
  if (duringDump) m.resolve.mockResolvedValueOnce(runtime);
  m.resolve.mockResolvedValueOnce({ ...runtime, session: { ...session, sandboxId: "replacement" } });
  await expect(sync()).rejects.toMatchObject({status:409, message:"Preview changed."});
  expect(m.run).toHaveBeenCalledTimes(duringDump ? 1 : 0);
  expect(m.save).not.toHaveBeenCalled();
  expect(m.release).toHaveBeenCalledOnce();
});
it("keeps the last good backup on a failed export", async () => {
  m.run.mockResolvedValue({exitCode:1});
  await expect(sync()).rejects.toMatchObject({status:503});
  expect(m.read).not.toHaveBeenCalled();
  expect(m.save).not.toHaveBeenCalled();
});
it("fails closed if the new VM cannot import and removes temporary files", async () => {
  m.run.mockResolvedValue({exitCode:1});
  await expect(loadPreviewData(box as never,Buffer.from("fixture"))).rejects.toThrow();
  expect(m.remove).toHaveBeenCalledTimes(2);
});
