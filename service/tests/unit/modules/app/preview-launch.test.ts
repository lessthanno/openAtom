import { describe, expect, it } from "vitest";
import { previewLaunch } from "@/modules/app/preview/launch";
import { PREVIEW_DEV_COMMAND, PREVIEW_PROCESSES, PREVIEW_STOP_COMMAND } from "@/modules/app/studio-turn-support";

function box(files: Record<string, string>) {
  return { files: { read: async (path: string) => files[path] ?? "" } } as never;
}

describe("preview scaffold selection", () => {
  it("matches the actual servers without killing its own shell", () => {
    const pattern = new RegExp(PREVIEW_PROCESSES);
    expect(`pgrep -f "${PREVIEW_PROCESSES}" && ${PREVIEW_STOP_COMMAND}`).not.toMatch(pattern);
    expect("node node_modules/next/dist/bin/next dev --webpack").toMatch(pattern);
    expect("node node_modules/vite/bin/vite.js --config frontend/vite.config.ts").toMatch(pattern);
  });
  it.each([15, 16])("launches Next %i on the editor port, using webpack for v16", async (major) => {
    const vm = box({ "/app/node_modules/next/package.json": JSON.stringify({ version: major + ".1.0" }) });
    const result = await previewLaunch(vm, "/app");
    expect(result.legacy).toBe(true);
    expect(result.command).toContain("next dev");
    expect(result.command).toContain("-p 3000");
    expect(result.command.includes("--webpack")).toBe(major >= 16);
    expect(PREVIEW_STOP_COMMAND).toContain("[n]ext-server");
  });
  it("prefers Vite for a split workspace with stale Next modules", async () => {
    const vm = box({ "/app/frontend/vite.config.ts": "export default {}", "/app/node_modules/next/package.json": "{}" });
    expect(await previewLaunch(vm, "/app")).toEqual({ legacy: false, command: PREVIEW_DEV_COMMAND });
  });
});
