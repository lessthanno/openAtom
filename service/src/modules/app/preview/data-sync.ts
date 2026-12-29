import type { AuthUser } from "@/common/guards/auth.guard";
import { loadAppRuntimeEnv } from "@/lib/app-runtime";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { localStage } from "../local-stage";
import { acquireStudioRuntimeLease } from "../studio-runtime-lease";
import { savePreviewData } from "./data-store";
import type { PreviewResources } from "./resources";

const dump = String.raw`python3 -I - <<'PY'
import socket, time, os, stat
target = '/tmp/oa-preview-data.gz'
if os.path.lexists(target): os.unlink(target)
for n in range(11):
    try:
        with socket.socket(socket.AF_UNIX) as sock:
            sock.settimeout(20)
            sock.connect('/tmp/oa-preview-data.sock')
            sock.sendall(b'dump\n')
            response = sock.makefile('rb').read(16)
            if response.strip() != b'OK': raise RuntimeError()
            break
    except (ConnectionRefusedError, FileNotFoundError):
        if n == 10: raise
        time.sleep(.1)
info = os.lstat(target)
if not stat.S_ISREG(info.st_mode) or not 18 <= info.st_size <= 8388608: raise RuntimeError()
PY`;

export function lockPreviewData(id: string) {
  return acquireStudioRuntimeLease(getRuntimeRedis(), "atoms:preview-data:" + id, { ttlMs: 60000 });
}

function previewOrigin(url: string | undefined) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try { return new URL(url).origin; } catch { return null; }
}

// Only the current authenticated preview may request a checkpoint. Neither
// the iframe nor the HTTP caller supplies bytes or a sandbox address.
export async function syncPreviewData(resources: PreviewResources, id: string, user: AuthUser,
  body: { runtimeSessionId?: string; previewUrl?: string }) {
  const started = performance.now();
  const origin = previewOrigin(body?.previewUrl);
  const resolve = async () => {
    const { session, buildSessionId } = await resources.refs.resolveRuntimeSessionRef(id, user);
    if (buildSessionId !== id || !session || session.state === "restoring" || session.state === "expired" ||
        session.sessionId !== body?.runtimeSessionId || !origin || previewOrigin(session.previewUrl) !== origin) {
      throw new ConflictException("Preview changed.");
    }
    return session;
  };
  const session = await resolve();
  // Wait only for this project's checkpoint lease, never replay a write or a build.
  // Keep the restore path fail-fast. Leave room for the dump within the 33s client timeout.
  // A hung worker must not renew a dump lock forever. Restoration retains its longer renewable lease.
  const acquire = () => acquireStudioRuntimeLease(getRuntimeRedis(), "atoms:preview-data:" + id,
    { ttlMs: 60000, autoRenew: false });
  let lease = await acquire();
  for (let attempt = 0; !lease && attempt < 9; attempt++) {
    const delay = Math.min(150 * 2 ** attempt, 750) + Math.floor(Math.random() * 100);
    if (performance.now() - started + delay > 6500) break;
    await new Promise<void>((done) => setTimeout(done, delay));
    lease = await acquire();
  }
  const ensureSamePreview = async () => {
    if ((await resolve()).sandboxId !== session.sandboxId) throw new ConflictException("Preview changed.");
  };
  if (!lease) {
    await ensureSamePreview();
    throw new ConflictException({ code: "PREVIEW_SYNC_BUSY", message: "Preview sync busy.", retryable: true });
  }
  // Reserve time for commit and cleanup. Do not begin work after a delayed Redis response.
  const budget = (limit: number) => {
    const left = Math.floor(29000 - (performance.now() - started));
    if (left < 500) throw new Error();
    return Math.min(left, limit);
  };
  let sandbox: Sandbox | undefined;
  try {
    await ensureSamePreview();
    const apiKey = loadAppRuntimeEnv(resources.configService).E2B_API_KEY;
    const info = await Sandbox.getInfo(session.sandboxId, { apiKey, requestTimeoutMs: budget(4000) });
    if (info.state !== "running") throw new Error();
    sandbox = await Sandbox.connect(session.sandboxId, { apiKey, requestTimeoutMs: budget(4000) });
    if (!await lease.isCurrent()) throw new Error();
    const result = await sandbox.commands.run(dump, { timeoutMs: 22500, requestTimeoutMs: budget(24000) });
    if (result.exitCode !== 0) throw new Error();
    const bytes = await sandbox.files.read("/tmp/oa-preview-data.gz", { format: "bytes", requestTimeoutMs: budget(10000) });
    await ensureSamePreview();
    if (!await lease.isCurrent()) throw new Error();
    budget(500);
    await savePreviewData(resources.prisma, id, user.id, session.sessionId, Buffer.from(bytes));
    void localStage(id, "preview-data-saved", Math.round(performance.now() - started));
    return { saved: true };
  } catch (error) {
    if (error instanceof ConflictException) throw error;
    void localStage(id, "preview-data-failed", Math.round(performance.now() - started));
    throw new ServiceUnavailableException("Could not back up preview data.");
  } finally {
    // A successor may now own the shared dump file. Never remove its snapshot.
    if (sandbox && await lease.isCurrent().catch(() => false) && performance.now() - started < 45000) {
      await sandbox.files.remove("/tmp/oa-preview-data.gz", { requestTimeoutMs: 1500 }).catch(() => {});
    }
    await lease.release().catch(() => {});
  }
}
