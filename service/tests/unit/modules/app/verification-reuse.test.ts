import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { SessionRecord } from "@/lib/e2b-sessions";
import { BROWSER_DELIVERY_GATE_SOURCE } from "@/modules/app/browser-delivery-gate-source";
import { installationId, inspectInstallation } from "@/modules/app/gates/dependency-state";
import { StudioPreviewRuntimeService } from "@/modules/app/studio-preview-runtime.service";
import { priorPersistence, rememberPersistence } from "@/modules/app/turn/display-proof";
import { takeCodeProof } from "@/modules/app/turn/verification-proof";

const owner = {
  userId: "u", buildSessionId: "project", sessionId: "runtime", sandboxId: "vm", generation: 1,
  workDir: "/app", previewUrl: "https://example.test", syncedDependencyFingerprint: "install:" + "a".repeat(64),
} as SessionRecord;
const persistence = [{ name: "save", ok: true }];
function snapshot(version: string, content: string) {
  return {
    id: "workspace:" + version.repeat(64), capturedAt: "2026-12-24",
    files: [
      { path: "frontend/src/App.tsx", digest: version, text: content, size: content.length },
      { path: ".atoms-delivery.json", digest: "manifest", size: 40 },
      { path: "backend/src/db.ts", digest: "db", size: 60 },
    ],
  };
}
const before = snapshot("a", "export const App = () => <main><h1>One</h1></main>");
const after = snapshot("b", "export const App = () => <main><h1>Two</h1></main>");

it("recognizes an actual installed tree and invalidates it for manifest, lock, installation or missing package changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-deps-"));
  const write = (file: string, data: object) => writeFileSync(join(dir, file), JSON.stringify(data));
  const inspect = () => execFileSync("bash", ["-c", inspectInstallation], { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();
  try {
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    mkdirSync(join(dir, "node_modules/react"));
    const lock = { packages: { "node_modules/react": { version: "1" } } };
    write("package.json", { dependencies: { react: "1" } });
    write("package-lock.json", lock);
    write("node_modules/.package-lock.json", lock);
    write("node_modules/react/package.json", { version: "1" });
    write("node_modules/.bin/tsc", {});
    const id = inspect();
    expect(id).toMatch(/^install:[a-f0-9]{64}$/);
    expect(inspect()).toBe(id);
    write("package-lock.json", { ...lock, lockfileVersion: 3 });
    expect(inspect()).not.toBe(id);
    write("package-lock.json", lock);
    write("package.json", { dependencies: { react: "^1" } });
    expect(inspect()).not.toBe(id);
    write("package.json", { dependencies: { react: "1" } });
    write("node_modules/react/changed.js", { new: true });
    expect(inspect()).not.toBe(id);
    write("node_modules/react/package.json", { version: "2" });
    expect(inspect).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reuses an inspected installation on the next session object without installing or restarting", async () => {
  const runtime = new StudioPreviewRuntimeService({} as never);
  const run = vi.fn().mockResolvedValue({ stdout: owner.syncedDependencyFingerprint, exitCode: 0 });
  const sandbox = { commands: { run } } as never;
  const send = vi.fn();
  await runtime.refreshSessionDependencyFingerprint(sandbox, { ...owner });
  const reloaded = { ...owner, syncedDependencyFingerprint: undefined };
  await runtime.syncDependenciesForManifestChange(sandbox, reloaded, send);
  expect(reloaded.syncedDependencyFingerprint).toBe(owner.syncedDependencyFingerprint);
  expect(run.mock.calls.map(call => call[0])).toEqual([inspectInstallation, inspectInstallation]);
  expect(send).not.toHaveBeenCalled();
});

it("reuses only an unchanged data path for static heading text within the same project and environment", async () => {
  rememberPersistence(owner, "first", before.id, persistence);
  expect(await priorPersistence(owner, "second", before, after)).toEqual(persistence);
  for (const field of ["userId", "buildSessionId", "sessionId", "sandboxId", "workDir", "previewUrl", "syncedDependencyFingerprint", "generation"]) {
    expect(await priorPersistence({ ...owner, [field]: "other" }, "second", before, after)).toBeUndefined();
  }
  for (const index of [1, 2]) {
    const changed = structuredClone(after);
    changed.files[index].digest = "changed";
    expect(await priorPersistence(owner, "second", before, changed)).toBeUndefined();
  }
  rememberPersistence(owner, "first", before.id, [{ name: "save", ok: false }]);
  expect(await priorPersistence(owner, "second", before, after)).toBeUndefined();
});

it.each(["<form><h1>One</h1></form>", "<label>One</label>", "<input value='One'/>", "<h1>{'One'}</h1>",
  "<h1 onClick={save}>One</h1>", "fetch('/api/One')", "localStorage.setItem('id','One')", "const text = '<h1>One</h1>'"])(
  "does not reuse database checks for %s", async (source) => {
    const base = snapshot("a", source);
    rememberPersistence(owner, "first", base.id, persistence);
    expect(await priorPersistence(owner, "second", base, snapshot("b", source.replace("One", "Two")))).toBeUndefined();
  }
);

it("only reuses a passed type check for the same turn, sandbox, installation and live bytes", async () => {
  const sandbox = {} as never;
  const context = { executionId: "exec", gate: "code", afterSnapshot: after } as never;
  const pass = {
    executionId: "exec", sandbox, sandboxId: owner.sandboxId, generation: 1, workDir: owner.workDir,
    source: after.id, reasons: ["TypeScript passed"], fingerprint: owner.syncedDependencyFingerprint!,
  };
  const live = async () => after.id;
  expect((await takeCodeProof(pass, context, sandbox, owner, live))?.evidence[0]).toBe("TypeScript passed");
  for (const bad of [undefined, { ...pass, reasons: [] }, { ...pass, executionId: "other" }, { ...pass, fingerprint: "stale" },
    { ...pass, sandboxId: "other" }, { ...pass, source: before.id }]) {
    expect(await takeCodeProof(bad, context, sandbox, owner, live)).toBeUndefined();
  }
  expect(await takeCodeProof(pass, context, sandbox, owner, async () => before.id)).toBeUndefined();
  expect(await takeCodeProof(pass, context, sandbox, owner, async () => { throw Error(); })).toBeUndefined();
});

it("keeps the sandbox delivery runner valid and guards persistence reuse with the live contract", () => {
  execFileSync(process.execPath, ["--input-type=module", "--check"], { input: BROWSER_DELIVERY_GATE_SOURCE });
  expect(BROWSER_DELIVERY_GATE_SOURCE).toContain('verifiedContract = process.argv.includes("--verified-contract=" + digest)');
  expect(BROWSER_DELIVERY_GATE_SOURCE).toContain('const gateMode = previous ? "all"');
});

it.each(["<main onClick={save}><h1>One</h1></main>", "<h1>One</h1>; const title = element.textContent",
  "<h1>One</h1>; const title = document.title", "const broken = ; <h1>One</h1>"])(
  "rejects untrusted display-only edits to %s", async source => {
    const base = snapshot("a", source);
    rememberPersistence(owner, "first", base.id, persistence);
    expect(await priorPersistence(owner, "second", base, snapshot("b", source.replace("One", "Two")))).toBeUndefined();
  }
);

it("reports only bounded reasons when installation checks fail", async () => {
  const miss = vi.fn();
  const run = vi.fn().mockRejectedValueOnce({ exitCode: 13, stderr: "private" })
    .mockResolvedValueOnce({ exitCode: 17, stdout: "private" }).mockRejectedValueOnce(new Error("private"));
  const box = { commands: { run } } as unknown as Parameters<typeof installationId>[0];
  for (let i = 0; i < 3; i++) expect(await installationId(box, "/app", miss)).toBeUndefined();
  expect(miss.mock.calls).toEqual([["installed-lock"], ["version"], ["transport"]]);
});
