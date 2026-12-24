import type { Sandbox } from "e2b";
import { PREVIEW_DEV_COMMAND } from "../studio-turn-support";

// A restore may switch scaffold generations, including during rollback.
export async function previewLaunch(sandbox: Sandbox, cwd: string) {
  const read = async (path: string) => sandbox.files.read(cwd + "/" + path, { format: "text" }).catch(() => "");
  if (!(await read("frontend/vite.config.ts"))) {
    const manifest = await read("node_modules/next/package.json");
    if (manifest) {
      const webpack = parseInt(JSON.parse(manifest).version, 10) >= 16 ? " --webpack" : "";
      return { legacy: true, command: "node node_modules/next/dist/bin/next dev" + webpack + " -H 0.0.0.0 -p 3000 > /tmp/preview-dev.log 2>&1" };
    }
  }
  return { legacy: false, command: PREVIEW_DEV_COMMAND };
}

export const snapshotInstall =
  "npm install --include=dev --registry=https://registry.npmjs.org --ignore-scripts --no-package-lock --prefer-offline " +
  "--no-audit --no-fund --legacy-peer-deps --fetch-retries=1 --fetch-retry-mintimeout=1000 --fetch-timeout=25000";
