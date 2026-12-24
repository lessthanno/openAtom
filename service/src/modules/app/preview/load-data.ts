import type { Sandbox } from "e2b";
import { DATA_RESTORE_SOURCE } from "./data-runtime";

// Run only on a newly allocated VM, before the application opens PGlite.
export async function loadPreviewData(sandbox: Sandbox, data: Buffer) {
  try {
    await sandbox.files.write("/tmp/oa-restore.gz", Uint8Array.from(data).buffer);
    await sandbox.files.write("/tmp/oa-restore.mjs", DATA_RESTORE_SOURCE);
    const result = await sandbox.commands.run("node /tmp/oa-restore.mjs >/dev/null 2>&1", {
      cwd: "/home/user/app", timeoutMs: 30000, requestTimeoutMs: 35000,
    });
    if (result.exitCode !== 0) throw new Error();
  } finally {
    await sandbox.files.remove("/tmp/oa-restore.gz").catch(() => {});
    await sandbox.files.remove("/tmp/oa-restore.mjs").catch(() => {});
  }
}
