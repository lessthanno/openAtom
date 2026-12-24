import { createHash } from "node:crypto";
import { HttpException, Injectable, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Sandbox } from "e2b";
import type { AuthUser } from "@/common/guards/auth.guard";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { acquireStudioRuntimeLease, type StudioRuntimeLease } from "./studio-runtime-lease";
import { VersionAccessService } from "./version-access.service";
import { startVersionApp } from "./version-preview/start-app";

const lifetime = 8 * 60_000;
const creationTimeout = 30_000;

// These are live-sandbox slots, not editor restore leases. Redis expires them
// even if the worker disappears; only a confirmed kill frees them early.
async function reserve(key: string, count: number): Promise<StudioRuntimeLease> {
  for (let i = 0; i < count; i++) {
    const slot = await acquireStudioRuntimeLease(getRuntimeRedis(), `atoms:version-preview:${key}:${i}`, {
      ttlMs: lifetime + creationTimeout + 10_000,
      autoRenew: false,
    });
    if (slot) return slot;
  }
  throw new HttpException({ code: "VERSION_PREVIEW_BUSY", message: "All preview slots are in use. Try again later." }, 429);
}

@Injectable()
export class VersionPreviewService {
  constructor(
    private readonly access: VersionAccessService,
    private readonly config: ConfigService
  ) {}

  owned(id: string, versionId: string, user: AuthUser, signal: AbortSignal) {
    return this.open(user.id, signal, () => this.access.ownedArchive(id, versionId, user));
  }

  shared(token: string, user: AuthUser, signal: AbortSignal) {
    return this.open(user.id, signal, () => this.access.sharedArchive(token));
  }

  private async open(scope: string, signal: AbortSignal, load: () => Promise<Uint8Array>): Promise<{ previewUrl: string }> {
    const slots: StudioRuntimeLease[] = [];
    let sandbox: Sandbox | undefined;
    let creating = false;
    try {
      signal.throwIfAborted();
      const archive = await load();
      if (archive.byteLength < 18 || archive.byteLength > 32 * 1024 * 1024 || archive[0] !== 31 || archive[1] !== 139) {
        throw new UnprocessableEntityException("Invalid or oversized snapshot.");
      }
      const template = this.config.get<string>("E2B_TEMPLATE_ID")?.trim();
      const apiKey = this.config.get<string>("E2B_API_KEY")?.trim();
      if (!template || !apiKey) throw Error("Unavailable");
      slots.push(await reserve(createHash("sha256").update(scope).digest("hex"), 3));
      slots.push(await reserve("global", 6));
      if (!(await slots[0].renew())) throw Error("Expired");

      // Never connect to an editor sandbox, touch its registration, or pass
      // platform secrets to generated code. An ambiguous create keeps its slot.
      signal.throwIfAborted();
      creating = true;
      sandbox = await Sandbox.create(template, {
        apiKey,
        envs: {},
        lifecycle: { onTimeout: "kill" },
        timeoutMs: lifetime,
        requestTimeoutMs: creationTimeout,
        network: { allowOut: ["registry.npmjs.org"], denyOut: ["0.0.0.0/0"] },
      });
      creating = false;
      signal.throwIfAborted();
      await startVersionApp(sandbox, archive, lifetime, signal);
      signal.throwIfAborted();
      const host = sandbox.getHost(3000);
      if (!/^3000-[a-z0-9-]+\.e2b\.app$/i.test(host)) throw Error("Invalid host");
      return { previewUrl: `https://${host}` };
    } catch (error) {
      if (!creating && (!sandbox || (await sandbox.kill({ requestTimeoutMs: 10_000 }).catch(() => false)))) {
        await Promise.allSettled(slots.map((slot) => slot.release()));
      }
      if (signal.aborted) throw new HttpException({ code: "VERSION_PREVIEW_CANCELLED", message: "Preview cancelled or timed out." }, 408);
      if (!sandbox && !creating && error instanceof HttpException && error.getStatus() < 500) throw error;
      throw new ServiceUnavailableException({ code: "VERSION_PREVIEW_FAILED", message: "Could not start this preview. Please try again." });
    }
  }
}
