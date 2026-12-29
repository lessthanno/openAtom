import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { isDefaultWebScaffold } from "@/modules/app/snapshots/restore-candidates";

vi.mock("@/lib/e2b-sessions", () => ({}));
vi.mock("@/modules/app/studio-build-runtime.service", () => ({}));
vi.mock("@/modules/app/studio-turn-support", () => ({}));
vi.mock("@/modules/app/snapshots/restore-source", () => ({}));

it.each(["App.tsx", "App.vue", "App.svelte", "app.component.ts", "render.js"])(
  "prevents saving or publishing an unfinished %s", async (name) => {
    const root = mkdtempSync(join(tmpdir(), "studio-default-"));
    const sandbox = { commands: { run: async (cmd: string, { cwd }: { cwd: string }) => ({
      stdout: execFileSync("sh", ["-c", cmd], { cwd, encoding: "utf8" }),
    }) } };
    const check = () => isDefaultWebScaffold({} as never, sandbox as never, root);
    try {
      const src = join(root, "frontend", "src");
      mkdirSync(src, { recursive: true });
      const file = join(src, name);
      writeFileSync(file, "ATOMS_TRANSIENT_SCAFFOLD_V1\n" + (name === "render.js" ? "" : 'data-atoms-transient-scaffold="v1"'));
      expect(await check()).toBe(true);
      writeFileSync(file, "working application");
      expect(await check()).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);
