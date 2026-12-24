import { randomUUID } from "node:crypto";
import { runCaptured } from "@/lib/app-runtime";
import { setPrebuildPassedIfCurrent, type SessionRecord } from "@/lib/e2b-sessions";
import { Sandbox } from "e2b";
import { hydrateStudioCheckpointRecovery, prepareStudioCheckpointRecovery, type StudioCheckpointRecovery } from "../studio-checkpoint-recovery";
import { waitForStudioPreviewReadiness } from "../studio-preview-readiness";
import { withStudioRestoreMutex } from "../studio-restore-lock";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { PREVIEW_DEV_COMMAND } from "../studio-turn-support";
import { type StudioSnapshotResources } from "./resources";

/**
 * Restore a sandbox's /home/user/app from the most recent AppSnapshot for a
 * given reference. `agentRef` accepts:
 *   - AppSnapshot.id (cuid)                           — specific version
 *   - BuildSession.id (12-hex studio sid)             — canonical, post-Phase-3
 *   - BuildSession.runtimeSessionId (`s_<16hex>`)     — runtime-linked session
 *   - Agent.id  (cuid)                                — legacy
 *   - Agent.sid (runtime sid, e.g. s_xxx)             — legacy
 *
 * Called from the dedicated Preview runtime restore path (and legacy build
 * reconnect fallbacks) to bring Code+Preview back after sandbox reaping.
 * The primary runtime restore API does not create an agent turn or publish
 * build SSE events. Its optional callback reports only request-local Preview stages.
 */
export async function restoreSandboxFromSid(
  resources: StudioSnapshotResources,
  sandbox: Sandbox,
  agentRef: string,
  session?: SessionRecord,
  ownerUserId?: string | null,
  onPhase?: (phase: string) => void
): Promise<{
  restored: boolean;
  reason?: string;
  appName?: string;
  appDescription?: string;
  agentId?: string;
}> {
  const ref = agentRef.trim();
  if (!ref) return { restored: false, reason: "empty agent ref" };

  return withStudioRestoreMutex(session?.sessionId?.trim() || ref, async () => {
    onPhase?.("restoring-source");
    let snap: { archive: unknown; archiveSize: number } | undefined;
    let checkpointRecovery: StudioCheckpointRecovery | undefined;
    let agentMeta: { id: string; name: string; description: string } | undefined;

    // Path 0: ref is a specific AppSnapshot.id from the version dropdown.
    const snapshotVersion = await resources.prisma.appSnapshot.findFirst({
      where: {
        id: ref,
        ...(ownerUserId
          ? {
              OR: [{ buildSession: { userId: ownerUserId } }, { agent: { creatorId: ownerUserId } }],
            }
          : {}),
      },
      select: {
        archive: true,
        archiveSize: true,
        agent: { select: { id: true, name: true, description: true } },
        buildSession: {
          select: {
            publishedAgent: { select: { id: true, name: true, description: true } },
          },
        },
      },
    });
    if (snapshotVersion) {
      snap = {
        archive: snapshotVersion.archive,
        archiveSize: snapshotVersion.archiveSize,
      };
      const meta = snapshotVersion.buildSession?.publishedAgent ?? snapshotVersion.agent;
      if (meta) {
        agentMeta = {
          id: meta.id,
          name: meta.name,
          description: meta.description ?? "",
        };
      }
    }

    // Path 1 (canonical, post-Phase-3): ref is a BuildSession.id (12-hex).
    // Hop session → appSnapshots(latest) → publishedAgent for name/desc.
    const buildSession = await resources.prisma.buildSession.findFirst({
      where: {
        OR: [{ id: ref }, { runtimeSessionId: ref }],
        ...(ownerUserId ? { userId: ownerUserId } : {}),
      },
      select: {
        id: true,
        userId: true,
        builtAgentId: true,
        appSnapshots: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { archive: true, archiveSize: true, createdAt: true },
        },
        studioBuildExecutions: {
          orderBy: { updatedAt: "desc" },
          take: 5,
          select: { executionId: true, buildSessionId: true, checkpoint: true, updatedAt: true },
        },
        publishedAgent: { select: { id: true, name: true, description: true } },
      },
    });
    if (buildSession?.appSnapshots[0]) {
      snap = buildSession.appSnapshots[0];
      if (buildSession.publishedAgent) {
        agentMeta = {
          id: buildSession.publishedAgent.id,
          name: buildSession.publishedAgent.name,
          description: buildSession.publishedAgent.description ?? "",
        };
      }
    }

    // Path 2 (BuildSession exists but has no own snapshot — Phase-2 backfill
    // didn't reach this AppSnapshot row). Use BuildSession.builtAgentId to
    // hop to the Agent and pull its latest snapshot. This is the dominant
    // path for sessions whose snapshots were created before the
    // `AppSnapshot.buildSessionId` column existed.
    if (!snap && buildSession?.builtAgentId) {
      const agent = await resources.prisma.agent.findFirst({
        where: {
          ...(ownerUserId ? { creatorId: ownerUserId } : {}),
          OR: [{ id: buildSession.builtAgentId }, { sid: buildSession.builtAgentId }],
        },
        select: {
          id: true,
          name: true,
          description: true,
          appSnapshots: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { archive: true, archiveSize: true },
          },
        },
      });
      if (agent?.appSnapshots[0]) {
        snap = agent.appSnapshots[0];
        agentMeta = {
          id: agent.id,
          name: agent.name,
          description: agent.description ?? "",
        };
      }
    }

    // Path 2b: the latest owner-bound BuildGraph checkpoint represents the
    // current turn and therefore takes precedence over an older draft
    // AppSnapshot. An explicit AppSnapshot ref has no matching BuildSession
    // here, so version-specific restore semantics remain pinned to that row.
    if (buildSession && ownerUserId && buildSession.userId === ownerUserId) {
      const savedAt = buildSession.appSnapshots[0]?.createdAt?.getTime() ?? 0;
      for (const execution of buildSession.studioBuildExecutions) {
        // A version saved or restored after this build is what the visitor chose.
        if (execution.updatedAt && execution.updatedAt.getTime() < savedAt) break;
        if (execution.buildSessionId !== buildSession.id || !execution.checkpoint || typeof execution.checkpoint !== "object") continue;
        try {
          const checkpoint = execution.checkpoint as { afterSnapshot?: unknown; beforeSnapshot?: unknown };
          checkpointRecovery = prepareStudioCheckpointRecovery(checkpoint.afterSnapshot ?? checkpoint.beforeSnapshot);
          snap = undefined;
          break;
        } catch (error) {
          resources.log.warn(
            { buildSessionId: buildSession.id, executionId: execution.executionId, err: error instanceof Error ? error.message : String(error) },
            "rejected invalid Studio checkpoint recovery source"
          );
        }
      }
    }

    // Path 3 (deepest legacy fallback): ref is an Agent.id / Agent.sid passed
    // directly — covers published-only apps that never had a BuildSession,
    // or callers (like /apps "Open editor") that still pass an agent ref.
    if (!snap && !checkpointRecovery) {
      const agent = await resources.prisma.agent.findFirst({
        where: {
          ...(ownerUserId ? { creatorId: ownerUserId } : {}),
          OR: [{ sid: ref }, { id: ref }],
        },
        select: {
          id: true,
          name: true,
          description: true,
          appSnapshots: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { archive: true, archiveSize: true },
          },
        },
      });
      if (agent?.appSnapshots[0]) {
        snap = agent.appSnapshots[0];
        agentMeta = {
          id: agent.id,
          name: agent.name,
          description: agent.description ?? "",
        };
      }
    }

    if (!snap && !checkpointRecovery) return { restored: false, reason: "no snapshot or valid owner-bound checkpoint for ref" };

    const stage = `/home/user/.atoms-restore-${randomUUID()}`;
    const live = "/home/user/app";
    const options = { cwd: "/home/user", timeoutMs: E2B_MAX_TIMEOUT_MS, requestTimeoutMs: E2B_MAX_TIMEOUT_MS };
    const run = async (command: string) => {
      const result = await runCaptured(sandbox, command, options);
      if (result.exitCode !== 0) throw new Error("Source restore command failed");
    };
    const stop = async () => {
      // Keep every pattern from matching the shell running this very command,
      // including literal substrings in any OTHER alternative (e.g. "next dev").
      const processes = [
        "[p]review-proxy.mjs", "[s]cripts/dev.mjs", "[n]pm run dev",
        "[v]ite --config frontend/vite.config.ts",
        "[v]ite/bin/vite.js", "[b]ackend/src/index.ts",
        "[n]ext dev", "[n]ext-server",
      ].join("|");
      await run(`pkill -f '${processes}' 2>/dev/null || true\nfor delay in 1 2 3 4 5; do sleep 1; pgrep -f '${processes}' >/dev/null || exit 0; done; exit 1`);
    };
    const start = async () => {
      // Re-evaluate the workspace on rollback, which can cross scaffold generations.
      const hasFile = (name: string) => sandbox.files.read(live + "/" + name, { format: "text" }).then(() => true, () => false);
      const legacy = !(await hasFile("frontend/vite.config.ts")) && (await hasFile("node_modules/next/package.json"));
      if (!legacy) await resources.runtime.installPreviewProxyRuntime(sandbox);
      const command = legacy ? "node node_modules/next/dist/bin/next dev -H 0.0.0.0 -p 3000 > /tmp/preview-dev.log 2>&1" : PREVIEW_DEV_COMMAND;
      await sandbox.commands.run(command, {
        cwd: live,
        background: true,
        timeoutMs: E2B_MAX_TIMEOUT_MS,
        requestTimeoutMs: 30_000,
        envs: { DATABASE_URL: `pglite://${live}/pgdata`, NEXT_TELEMETRY_DISABLED: "1" },
      });
      const result = await waitForStudioPreviewReadiness(sandbox, {
        attempts: 60,
        portAttempts: 1,
        retryDelayMs: 1_000,
        rejectDefaultScaffold: true,
      });
      if (result.status !== "ready") throw new Error("Preview unavailable");
    };

    let stopping = false;
    let preserveRecovery = false;
    try {
      // Never unpack or install in the live workspace. Both recovery sources
      // must be complete before the original server is interrupted.
      await run(`umask 077 && mkdir ${stage} && mkdir ${stage}/app`);
      if (checkpointRecovery) {
        await hydrateStudioCheckpointRecovery(sandbox, checkpointRecovery, stage + "/app");
      } else if (snap) {
        const buf = snap.archive as Uint8Array;
        await sandbox.files.write(stage + "/source.tar.gz", Uint8Array.from(buf).buffer);
        await run(`cd ${stage} && python3 -I - <<'PY'
from pathlib import Path
import shutil, tarfile
total = 0
with tarfile.open("source.tar.gz", "r|gz") as archive:
    for index, member in enumerate(archive):
        path = Path(member.name)
        if not path.parts or path.parts[0] != "app" or ".." in path.parts:
            raise ValueError("Invalid source path")
        total += member.size
        if total > 64 * 1024 * 1024 or index >= 4000:
            raise ValueError("Source archive too large")
        if member.isdir() or path.parts[1:2] in {("pgdata",), ("dist",), (".next",), ("node_modules",)}:
            continue
        if path.parts[1:3] in {("frontend", "dist"), ("backend", "dist")}:
            continue
        if not member.isfile():
            raise ValueError("Unexpected archive entry")
        path.parent.mkdir(parents=True, exist_ok=True)
        with archive.extractfile(member) as src, path.open("xb") as dest:
            shutil.copyfileobj(src, dest)
PY`);
      }
      onPhase?.("installing-deps");
      await run(`cd ${stage}/app && test -f package.json && npm install --include=dev --ignore-scripts --no-audit --no-fund --legacy-peer-deps`);
      await run(`test ! -L ${live} && test ! -L ${live}/pgdata && mkdir -p ${live}`);

      stopping = true;
      await stop();
      // The private, offline data backup covers migrations run by a new server
      // that subsequently fails readiness. Successful restores never move pgdata.
      await run(`cd ${stage} && python3 -I - <<'PY'
from pathlib import Path
import shutil
live = Path("/home/user/app")
data = live / "pgdata"
if live.is_symlink() or data.is_symlink():
    raise ValueError("Invalid workspace")
previous = Path("previous")
previous.mkdir()
if data.exists():
    shutil.copytree(data, "offline-data", symlinks=True)
for item in live.iterdir():
    if item.name != "pgdata":
        item.rename(previous / item.name)
Path("switching").touch()
for item in Path("app").iterdir():
    if item.name == "pgdata":
        raise ValueError("Snapshot must not supply database files")
    item.rename(live / item.name)
PY`);
      onPhase?.("starting-preview");
      await start();
      if (session) {
        await resources.runtime.refreshSessionDependencyFingerprint(sandbox, session).catch(() => {});
        session.prebuildPassed = undefined;
        await setPrebuildPassedIfCurrent(session.sessionId, session.sandboxId, undefined).catch(() => {});
      }
    } catch {
      if (stopping) {
        try {
          await stop();
          await run(`cd ${stage} && python3 -I - <<'PY'
from pathlib import Path
live = Path("/home/user/app")
previous = Path("previous")
if Path("switching").exists():
    failed = Path("failed")
    failed.mkdir()
    for item in live.iterdir():
        item.rename(failed / item.name)
    if Path("offline-data").exists():
        Path("offline-data").rename(live / "pgdata")
    Path("switching").unlink()
if previous.exists():
    for item in previous.iterdir():
        item.rename(live / item.name)
PY`);
          await start();
        } catch {
          preserveRecovery = true;
          return { restored: false, reason: "Restore failed; automatic rollback could not be verified. Recovery files were retained." };
        }
      }
      return { restored: false, reason: stopping ? "Restore failed; previous preview restored." : "Source preparation failed; workspace unchanged." };
    } finally {
      if (!preserveRecovery) await run(`rm -rf -- ${stage}`).catch(() => {});
    }
    return {
      restored: true,
      ...(agentMeta?.id ? { agentId: agentMeta.id } : {}),
      ...(agentMeta?.name ? { appName: agentMeta.name } : {}),
      ...(agentMeta?.description ? { appDescription: agentMeta.description } : {}),
    };
  });
}
