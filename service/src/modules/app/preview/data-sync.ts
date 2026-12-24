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

// Only the current authenticated preview may request a checkpoint. Neither
// the iframe nor the HTTP caller supplies bytes or a sandbox address.
export async function syncPreviewData(resources: PreviewResources, id: string, user: AuthUser,
  body: { runtimeSessionId?: string; previewUrl?: string }) {
  const started = performance.now();
  const resolve = async () => {
    const { session, buildSessionId } = await resources.refs.resolveRuntimeSessionRef(id, user);
    if (buildSessionId !== id || !session || session.state === "restoring" || session.state === "expired" ||
        session.sessionId !== body?.runtimeSessionId || typeof body?.previewUrl !== "string" ||
        new URL(session.previewUrl).origin !== new URL(body.previewUrl).origin) {
      throw new ConflictException("Preview changed.");
    }
    return session;
  };
  const session = await resolve();
  const lease = await lockPreviewData(id);
  if (!lease) throw new ConflictException("Preview sync busy.");
  let sandbox: Sandbox | undefined;
  try {
    const apiKey = loadAppRuntimeEnv(resources.configService).E2B_API_KEY;
    const info = await Sandbox.getInfo(session.sandboxId, { apiKey, requestTimeoutMs: 4000 });
    if (info.state !== "running") throw new Error();
    sandbox = await Sandbox.connect(session.sandboxId, { apiKey, requestTimeoutMs: 4000 });
    const result = await sandbox.commands.run(dump, { timeoutMs: 22500, requestTimeoutMs: 24000 });
    if (result.exitCode !== 0) throw new Error();
    const bytes = await sandbox.files.read("/tmp/oa-preview-data.gz", { format: "bytes", requestTimeoutMs: 10000 });
    if ((await resolve()).sandboxId !== session.sandboxId || !await lease.isCurrent()) throw new Error();
    await savePreviewData(resources.prisma, id, user.id, session.sessionId, Buffer.from(bytes));
    void localStage(id, "preview-data-saved", Math.round(performance.now() - started));
    return { saved: true };
  } catch {
    void localStage(id, "preview-data-failed", Math.round(performance.now() - started));
    throw new ServiceUnavailableException("Could not back up preview data.");
  } finally {
    if (sandbox) await sandbox.files.remove("/tmp/oa-preview-data.gz").catch(() => {});
    await lease.release().catch(() => {});
  }
}
