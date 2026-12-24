import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { SessionRecord } from "@/lib/e2b-sessions";
import { inspectInstallation } from "@/modules/app/gates/dependency-state";
import { StudioPreviewRuntimeService } from "@/modules/app/studio-preview-runtime.service";

const dir = mkdtempSync(join(tmpdir(), "studio-restored-deps-"));
afterEach(() => rmSync(dir, { force: true, recursive: true }));

it("rechecks a restored npm installation without a root lock across session reloads", { timeout: 25000 }, async () => {
  const write = (file: string, data: object) => writeFileSync(join(dir, file), JSON.stringify(data));
  const inspect = (script = inspectInstallation) => {
    const { status, stdout } = spawnSync("bash", ["-c", script], { cwd: dir, encoding: "utf8" });
    return { exitCode: status, stdout };
  };
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  mkdirSync(join(dir, "node_modules/react"));
  const lock = { lockfileVersion: 3, packages: { "node_modules/react": { version: "19.2.7" } } };
  write("package.json", { dependencies: { react: "^19.2.0" } });
  write("node_modules/.package-lock.json", lock);
  write("node_modules/react/package.json", { name: "react", version: "19.2.7" });
  write("node_modules/.bin/tsc", {});
  const session = {
    userId: "u", buildSessionId: "project", sessionId: "runtime", sandboxId: "vm", generation: 1,
    workDir: dir, previewUrl: "https://example.test",
  } as SessionRecord;
  const runtime = new StudioPreviewRuntimeService({} as never);
  const run = vi.fn(async (script: string) => inspect(script));
  const box = { commands: { run } } as never;
  const reloaded = { ...session };
  await runtime.refreshSessionDependencyFingerprint(box, session);
  expect(session.syncedDependencyFingerprint).toMatch(/^install:[a-f0-9]{64}$/);
  const send = vi.fn();
  await runtime.syncDependenciesForManifestChange(box, reloaded, send);
  expect(reloaded.syncedDependencyFingerprint).toBe(session.syncedDependencyFingerprint);
  expect(run.mock.calls.map(([command]) => command)).toEqual([inspectInstallation, inspectInstallation]);
  expect(send).not.toHaveBeenCalled();

  write("node_modules/react/changed.js", { changed: true });
  expect(inspect().stdout.trim()).not.toBe(session.syncedDependencyFingerprint);
  write("package.json", { dependencies: { react: "^18.0.0" } });
  expect(inspect().exitCode).toBe(19);
  write("package.json", { dependencies: { react: "^19.2.0" } });
  write("node_modules/react/package.json", { name: "react", version: "19.2.6" });
  expect(inspect().exitCode).toBe(17);
  write("package-lock.json", {});
  expect(inspect().exitCode).toBe(15);
  rmSync(join(dir, "node_modules/.package-lock.json"));
  expect(inspect().exitCode).toBe(13);
}, 15_000);

it("does not accept an unchanged manifest after npm rejects the installed tree", async () => {
  const runtime = new StudioPreviewRuntimeService({} as never);
  const box = {
    commands: { run: async () => ({ exitCode: 19, stdout: "" }) },
    files: { read: async () => '{"dependencies":{"react":"^19.2.0"}}' },
  } as never;
  const session = { workDir: "/app" } as SessionRecord;
  await runtime.refreshSessionDependencyFingerprint(box, session);
  expect(session.syncedDependencyFingerprint).toContain("react");
  const stopBeforeInstall = () => { throw new Error("install requested"); };
  await expect(runtime.syncDependenciesForManifestChange(box, session, stopBeforeInstall)).rejects.toThrow("install requested");
  expect(session.syncedDependencyFingerprint).toBeUndefined();
});
