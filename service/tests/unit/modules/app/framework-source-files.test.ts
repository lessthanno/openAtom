import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { sessionFiles } from "@/modules/app/preview/source-files";
import * as downloads from "@/modules/app/snapshots/export-source";

vi.mock("e2b", () => ({
  Sandbox: { connect: async () => ({ files: { read: async (file: string) => readFileSync(file, "utf8") } }) },
}));
vi.mock("@/lib/app-runtime", () => ({
  loadAppRuntimeEnv: () => ({}),
  runCaptured: async (_box: unknown, command: string) => ({
    // The size probe uses GNU stat, which is not portable to macOS.
    stdout: command.includes("find .") ? execFileSync("sh", ["-c", command], { encoding: "utf8" }) : "",
  }),
}));

it.each(["App.vue", "App.svelte", "app.component.ts", "App.tsx", "render.js"])(
  "lists, reads and exports the framework component %s", async (name) => {
    const dir = mkdtempSync(join(tmpdir(), "framework-source-"));
    const workDir = join(dir, "app");
    const path = "frontend/src/" + name;
    const body = "<main>示例</main>";
    const refs = { resolveRuntimeSessionRef: async () => ({ session: { workDir, sessionId: "project" } }) };
    try {
      mkdirSync(join(workDir, "frontend/src"), { recursive: true });
      mkdirSync(join(workDir, "pgdata"));
      writeFileSync(join(workDir, path), body);
      writeFileSync(join(workDir, "pgdata", name), "excluded");
      const listing = await sessionFiles({ refs } as never, "project");
      expect(listing.files?.map(file => file.path)).toEqual([path]);
      expect(await sessionFiles({ refs } as never, "project", path)).toEqual({ path, content: body });
      writeFileSync(join(workDir, "frontend/src", "private-" + name), 'const secret = "fixture"');
      const archive = execFileSync("tar", ["--format=ustar", "-czf", "-", "-C", dir, "app"], {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      });
      const db = { appSnapshot: { findFirst: async () => ({ archive, archiveSize: archive.length }) } };
      const result = await downloads.exportSource(db as never, { id: "owner" }, "project");
      expect(execFileSync("tar", ["-tzf", "-"], { input: result, encoding: "utf8" }).trim()).toBe("app/" + path);
      // The deployed demo adapter also displays the filtered archive when the VM is offline.
      if ("demoSourceFiles" in downloads && typeof downloads.demoSourceFiles === "function") {
        expect(await downloads.demoSourceFiles(archive)).toEqual([{ path, text: body }]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
