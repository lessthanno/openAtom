import type { AuthUser } from "@/common/guards/auth.guard";
import { AppRuntimeError, assertFlyEnv, createAppSandbox, loadAppRuntimeEnv, reconnectAppSandbox, sseStream, type SseSend } from "@/lib/app-runtime";
import { createSession, deleteSession, getSession, markSessionStateIfCurrent, updateSessionRuntime } from "@/lib/e2b-sessions";
import { makeFlyAppName } from "@/lib/fly-deploy";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { BadRequestException, HttpException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { sseHeaders } from "../studio-turn-support";
import { type StudioPublishResources } from "./resources";
import { recordDeployFrame, initDeployState, deployQuotaLockKey, finishDeployState } from "./deploy-state";
import { resolveDeployIdentity } from "./deployment-identity";
import { assertPublishedAgentLimit } from "./publish-access";
import { ensurePublishSourceReady, ensurePublishReady } from "./publish-readiness";
import { releaseToFly } from "./release-to-fly";
import { persistRelease } from "./persist-release";

export function deploySse(
  resources: StudioPublishResources,
  id: string,
  opts: { user?: AuthUser } = {}
): { stream: Readable; headers: Record<string, string> } {
  let env;
  try {
    env = loadAppRuntimeEnv(resources.configService);
    assertFlyEnv(env);
  } catch (err) {
    if (err instanceof AppRuntimeError) {
      throw new HttpException({ code: "APP_RUNTIME", message: err.message }, err.status);
    }
    throw err;
  }
  const deployEnv = env as typeof env & {
    FLY_API_TOKEN: string;
    FLY_ORG_SLUG: string;
    FLY_REGION: string;
    FLY_PUBLIC_APPS_DOMAIN: string;
  };

  return {
    stream: sseStream(async (rawSend: SseSend) => {
      let deployRuntimeSessionId = id;
      let deployFrameWriteChain: Promise<void> = Promise.resolve();
      // Keep a compact breakdown in the existing build log, even if flyctl
      // output pushes early messages past the replay limit.
      const durations = new Map<string, number>();
      let phase = "prepare";
      let since = Date.now();
      const send: SseSend = (frame) => {
        const terminal = frame.deployed || frame.error || frame.cancelled;
        if (terminal || (typeof frame.phase === "string" && frame.phase !== phase)) {
          const now = Date.now();
          durations.set(phase, (durations.get(phase) ?? 0) + now - since);
          since = now;
          if (typeof frame.phase === "string") phase = frame.phase;
          if (terminal) {
            const summary = [...durations].map(([key, ms]) => key + "=" + ms + "ms").join(" ");
            frame = { ...frame, log: (frame.log || "") + "\n[deploy] " + summary + "\n" };
          }
        }
        rawSend(frame);
        const runtimeSessionIdAtSend = deployRuntimeSessionId;
        deployFrameWriteChain = deployFrameWriteChain
          .then(async () => {
            await recordDeployFrame(resources, id, frame);
            if (runtimeSessionIdAtSend !== id) {
              await recordDeployFrame(resources, runtimeSessionIdAtSend, frame);
            }
          })
          .catch((err) => {
            resources.log.warn({ err, sid: id, runtimeSessionId: runtimeSessionIdAtSend }, "record app deploy frame failed");
          });
      };
      const deployLockKey = resources.runtime.deployLockKey(id);
      const deployLockToken = randomBytes(12).toString("hex");
      const deployLock = await getRuntimeRedis().set(deployLockKey, deployLockToken, "PX", E2B_MAX_TIMEOUT_MS, "NX");
      if (deployLock !== "OK") {
        rawSend({
          error: "This app is already publishing. Please wait.",
        });
        return;
      }
      await initDeployState(resources, id).catch((err) => {
        resources.log.warn({ err, sid: id }, "init app deploy state failed");
      });
      const deployLog = (message: string, extra: Record<string, unknown> = {}) => {
        resources.log.info({ sid: id, ...extra }, `[deploy] ${message}`);
      };
      const heldDeployLockKeys = new Set<string>([deployLockKey]);
      const extraDeployLockKeys: string[] = [];
      const acquireDeployLockFor = async (sessionId: string): Promise<boolean> => {
        const key = resources.runtime.deployLockKey(sessionId);
        if (heldDeployLockKeys.has(key)) return true;
        const lock = await getRuntimeRedis().set(key, deployLockToken, "PX", E2B_MAX_TIMEOUT_MS, "NX");
        if (lock !== "OK") {
          send({
            error: "This app is already publishing. Please wait.",
          });
          return false;
        }
        heldDeployLockKeys.add(key);
        extraDeployLockKeys.push(key);
        return true;
      };
      let abort: AbortController | null = null;
      let quotaLockKey: string | null = null;
      let quotaLockToken: string | null = null;
      try {
        deployLog("request accepted");
        if (!opts.user) {
          send({ error: "Visitor identity expired. Refresh the page." });
          return;
        }
        // Resolve session lazily inside the SSE producer so we can do async
        // DB recovery (Prisma) without changing deploySse to async. The
        // Studio URL carries BuildSession.id, while the live sandbox is keyed
        // by runtimeSessionId, so deploy must resolve the durable ref first.
        const runtime = await resources.refs.resolveRuntimeSessionRef(id, opts.user);
        let session = runtime.session;
        if (runtime.sessionId !== id) {
          deployRuntimeSessionId = runtime.sessionId;
        }
        let recoveredFromDb = false;
        if (!session) {
          // Service may have hot-restarted (dev) or this is a stale browser
          // tab from before a redeploy. Recover from whichever stable key we
          // still have:
          //   - Agent.sid / Agent.id (legacy direct-open path)
          //   - BuildSession.id (the current /studio/app/<id>/editor route)
          //   - BuildSession.runtimeSessionId (active sandbox sid before restart)
          // We synthesize a placeholder session keyed to the durable runtime
          // identity so restoreSandboxFromSid() can untar the latest snapshot.
          const buildSession = await resources.prisma.buildSession.findFirst({
            where: {
              ...{ userId: opts.user.id },
              OR: [{ id }, { runtimeSessionId: id }],
            },
            select: {
              id: true,
              runtimeSessionId: true,
              builtAgentId: true,
              builtAgentUrl: true,
              appSnapshots: {
                take: 1,
                orderBy: { createdAt: "desc" },
                select: { id: true },
              },
            },
          });
          const agentOr: Array<{ sid: string } | { id: string }> = [{ sid: id }, { id }];
          if (buildSession?.builtAgentId) {
            agentOr.push({ id: buildSession.builtAgentId });
          }
          const agent = await resources.prisma.agent.findFirst({
            where: {
              ...{ creatorId: opts.user.id },
              OR: agentOr,
            },
            select: {
              id: true,
              sid: true,
              flyAppName: true,
              deployedUrl: true,
              appSnapshots: {
                take: 1,
                orderBy: { createdAt: "desc" },
                select: { id: true },
              },
            },
          });
          const hasBuildSnapshot = Boolean(buildSession?.appSnapshots[0]);
          const hasAgentSnapshot = Boolean(agent?.appSnapshots[0]);
          if (!hasBuildSnapshot && !hasAgentSnapshot) {
            send({
              error: "No publishable source was found. Finish a build first.",
            });
            return;
          }
          // Synthesize a placeholder session. Pin flyAppName + deployedUrl
          // from DB so this deploy UPDATES the existing Fly app instead of
          // creating a duplicate.
          const deployedUrl = (agent?.deployedUrl ?? buildSession?.builtAgentUrl ?? null)?.trim() || undefined;
          const recoveredSessionId = buildSession?.runtimeSessionId ?? agent?.sid ?? agent?.id ?? buildSession?.id ?? id;
          session = {
            sessionId: recoveredSessionId,
            sandboxId: "",
            previewUrl: "",
            workDir: "/home/user/app",
            state: "deploying",
            turnCount: 0,
            createdAt: Date.now(),
            lastActiveAt: Date.now(),
            flyAppName: agent?.flyAppName ?? undefined,
            deployedUrl,
            originSid: agent?.sid ?? buildSession?.runtimeSessionId ?? buildSession?.id ?? undefined,
            userId: opts.user.id,
            buildSessionId: buildSession?.id ?? null,
          };
          recoveredFromDb = true;
          deployRuntimeSessionId = session.sessionId;
          if (!(await acquireDeployLockFor(session.sessionId))) {
            return;
          }
        } else {
          await resources.refs.assertRuntimeOwner(opts.user, id, session);
          deployRuntimeSessionId = session.sessionId;
          if (!(await acquireDeployLockFor(session.sessionId))) {
            return;
          }
          await markSessionStateIfCurrent(session.sessionId, "deploying", session.sandboxId).catch(() => false);
        }
        if (!session) {
          send({ error: "The runtime for this project was not found." });
          return;
        }

        send({ phase: "reconnecting", message: "Connecting to the sandbox…" });
        deployLog("connecting to sandbox", {
          recoveredFromDb,
          runtimeSessionId: session.sessionId,
          sandboxId: session.sandboxId || null,
        });
        // Two recovery paths land here:
        //   (a) sandbox in session is alive -> reconnect.
        //   (b) sandbox missing entirely (recoveredFromDb) OR reaped ->
        //       create fresh + restore latest AppSnapshot.
        let sandbox = recoveredFromDb ? null : await reconnectAppSandbox(deployEnv, session, send);
        if (!sandbox) {
          send({
            phase: "restoring",
            message: recoveredFromDb
              ? "The runtime was lost. Restoring from the latest saved source…"
              : "The sandbox expired. Restoring from the latest saved source…",
          });
          deployLog("rebuilding sandbox from snapshot", { recoveredFromDb });
          const created = await createAppSandbox(deployEnv, send, {
            sessionId: session.sessionId,
            userId: opts.user.id,
            buildSessionId: session.buildSessionId ?? undefined,
            state: "deploying",
          });
          if (!created) return;
          sandbox = created.sandbox;
          // Replace the server-side session record so later code (flyAppName,
          // deploy path, workDir) points at the fresh sandbox.
          const replacedLifecycleId = session.sandboxId;
          Object.assign(session, {
            sandboxId: created.session.sandboxId,
            previewUrl: created.session.previewUrl,
            workDir: created.session.workDir,
          });
          if (recoveredFromDb) {
            if (created.session.sessionId !== session.sessionId) {
              await deleteSession(created.session.sessionId, { expectedLifecycleId: created.session.sandboxId }).catch(() => {});
            }
            session = await createSession({
              sessionId: session.sessionId,
              sandboxId: session.sandboxId,
              previewUrl: session.previewUrl,
              workDir: session.workDir,
              state: "deploying",
              userId: opts.user?.id,
              buildSessionId: session.buildSessionId,
              flyAppName: session.flyAppName,
              deployedUrl: session.deployedUrl,
              originSid: session.originSid,
            });
            deployRuntimeSessionId = session.sessionId;
          } else {
            const runtimeUpdated = await updateSessionRuntime(session.sessionId, replacedLifecycleId, {
              sandboxId: session.sandboxId,
              previewUrl: session.previewUrl,
              workDir: session.workDir,
              state: "deploying",
            });
            if (!runtimeUpdated) {
              await sandbox.kill().catch(() => {});
              send({ error: "The runtime changed during restore. Publish again." });
              return;
            }
          }
          await resources.runtime.refreshSessionDependencyFingerprint(sandbox, session).catch(() => {});
          const r = await resources.snapshots.restoreSandboxFromCandidates(
            sandbox,
            resources.snapshots.snapshotRestoreRefs(id, session),
            session,
            opts.user?.id
          );
          if (!r.restored) {
            deployLog("source restore failed", {
              reason: r.reason ?? "unknown",
            });
            send({
              error: "The sandbox was rebuilt, but source restore failed. Please retry.",
            });
            return;
          }
          send({
            phase: "restored",
            message: "Source restored. Continuing publish…",
          });
          deployLog("source restored");
        }

        // Re-deploys must update the same Fly app. Runtime sandboxes are
        // disposable, so resolve the durable publish identity from BuildSession
        // / Agent before falling back to the in-memory session.
        const deployIdentity = await resolveDeployIdentity(resources, id, session, opts.user);
        const resolvedFlyAppName = deployIdentity.flyAppName ?? (deployIdentity.buildSessionId ? null : session.flyAppName);
        const resolvedDeployedUrl = deployIdentity.deployedUrl && !/\.e2b\.app\b/i.test(deployIdentity.deployedUrl) ? deployIdentity.deployedUrl : null;
        if (resolvedFlyAppName) session.flyAppName = resolvedFlyAppName;
        if (resolvedDeployedUrl) session.deployedUrl = resolvedDeployedUrl;
        const durableBuildSessionId = deployIdentity.buildSessionId;
        const alreadyConsumesPublishSlot = deployIdentity.status === "PUBLISHED" || Boolean(resolvedDeployedUrl);
        if (!alreadyConsumesPublishSlot) {
          quotaLockKey = deployQuotaLockKey(resources, opts.user.id);
          quotaLockToken = randomBytes(12).toString("hex");
          const quotaLock = await getRuntimeRedis().set(quotaLockKey, quotaLockToken, "PX", E2B_MAX_TIMEOUT_MS, "NX");
          if (quotaLock !== "OK") {
            send({
              error: "Another app is publishing. Wait for it to finish.",
            });
            return;
          }
          try {
            await assertPublishedAgentLimit(resources, opts.user, {
              excludeAgentId: deployIdentity.agentId,
            });
          } catch (err) {
            if (err instanceof BadRequestException) {
              const response = err.getResponse();
              const message =
                typeof response === "object" && response !== null && "message" in response && typeof response.message === "string"
                  ? response.message
                  : "No publish slots remain.";
              send({ error: message });
              return;
            }
            throw err;
          }
        }
        const firstDeployNameSeed = durableBuildSessionId ?? session.buildSessionId ?? session.originSid ?? session.sessionId;
        const flyAppName = resolvedFlyAppName ?? makeFlyAppName(firstDeployNameSeed);
        const isFirstDeploy = !resolvedFlyAppName;

        // Always run publish prep in a fresh isolated copy right before deploy.
        // Silent background prebuild is only a readiness signal; it must not be
        // trusted as the source of live frontend/dist artifacts because those
        // files would corrupt the running preview if copied eagerly.
        //
        // IMPORTANT: Fly deploy must use the isolated build dir as its build
        // context. Never copy production dist artifacts back into the live
        // workDir, otherwise the running preview starts serving a mixed
        // development/production tree and appears "broken" right after publish.
        abort = new AbortController();
        resources.activeDeploys.set(session.sessionId, abort);
        const { signal } = abort;
        const sourceReady = await ensurePublishSourceReady(resources, sandbox, session, send, {
          requestRef: id,
          ownerUserId: opts.user.id,
        });
        if (!sourceReady) return;
        deployLog("source ready");
        const publishDir = await ensurePublishReady(resources, sandbox, session, deployEnv, send, signal).catch((error: unknown) => {
          if (signal.aborted) return null;
          throw error;
        });
        if (!publishDir) {
          send({ phase: "cancelled", message: "Publish cancelled", cancelled: true });
          return;
        }
        deployLog("publish build ready", { publishDir });
        const release = await releaseToFly({ resources, sandbox, session, send, deployLog, flyAppName, isFirstDeploy, deployEnv, publishDir, signal });
        if (!release) return;
        await persistRelease({
          resources,
          sandbox,
          session,
          send,
          deployLog,
          flyAppName,
          isFirstDeploy,
          id,
          user: opts.user,
          deployedUrl: release.deployedUrl,
          createdHere: release.createdHere,
          durableBuildSessionId,
          existingAgentId: deployIdentity.agentId,
        });
      } finally {
        if (abort && resources.activeDeploys.get(deployRuntimeSessionId) === abort) resources.activeDeploys.delete(deployRuntimeSessionId);
        await deployFrameWriteChain.catch((err) => {
          resources.log.warn({ err, sid: id }, "flush app deploy frame writes failed");
        });
        const runtimeSession = await getSession(deployRuntimeSessionId).catch(() => null);
        if (runtimeSession) {
          await markSessionStateIfCurrent(deployRuntimeSessionId, "active", runtimeSession.sandboxId).catch(() => false);
        }
        await finishDeployState(resources, id, "done").catch(() => {});
        if (deployRuntimeSessionId !== id) {
          await finishDeployState(resources, deployRuntimeSessionId, "done").catch(() => {});
        }
        for (const key of extraDeployLockKeys) {
          await resources.runtime.releaseRedisLock(key, deployLockToken);
        }
        await resources.runtime.releaseRedisLock(deployLockKey, deployLockToken);
        if (quotaLockKey && quotaLockToken) {
          await resources.runtime.releaseRedisLock(quotaLockKey, quotaLockToken);
        }
      }
    }),
    headers: sseHeaders(),
  };
}
