import { capacityMessage, capacityDenied } from "./capacity";
import { createFlyBuildContext, createFlyCli, deployToFly, ensureDataVolume, ensureFlyApp, ensurePublicAddresses } from "@/lib/fly-cli";
import { rm } from "node:fs/promises";
import { buildFlyAppPublicUrl, type SseSend } from "@/lib/app-runtime";
import { extractPublicReadinessPathsFromDeliveryManifest, waitForPublicDeploymentReady } from "@/lib/fly-deploy";
import { type StudioPublishResources } from "./resources";
import { destroyFlyApp } from "./teardown";

import type { Sandbox } from "e2b";
import type { SessionRecord } from "@/lib/e2b-sessions";
import type { AppRuntimeEnv } from "@/lib/app-runtime";
export async function releaseToFly({
  resources,
  sandbox,
  session,
  send,
  deployLog,
  flyAppName,
  isFirstDeploy,
  deployEnv,
  publishDir,
  signal,
}: {
  resources: StudioPublishResources;
  sandbox: Sandbox;
  session: SessionRecord;
  send: SseSend;
  deployLog: (message: string, extra?: Record<string, unknown>) => void;
  flyAppName: string;
  isFirstDeploy: boolean;
  deployEnv: Required<AppRuntimeEnv>;
  publishDir: string;
  signal: AbortSignal;
}) {
  let publicReadinessPaths = ["/"];
  const playerPaths = new Set<string>();
  let buildContext: string | null = null;
  let createdHere = false;
  const cleanup = async () => {
    if (!isFirstDeploy || !createdHere) return "";
    const removed = await destroyFlyApp(resources, flyAppName).catch(() => ({ ok: false }));
    if (removed.ok) return "";
    resources.log.error({ flyAppName }, "unverified first release cleanup failed");
    return " Cleanup could not be confirmed. Check Fly before retrying.";
  };

  try {
    send({ phase: "packaging", message: "Packaging the app…" });
    const deliveryManifest = await sandbox.files.read(`${publishDir}/.atoms-delivery.json`, { format: "text" }).catch(() => null);
    publicReadinessPaths = extractPublicReadinessPathsFromDeliveryManifest(deliveryManifest, playerPaths);
    buildContext = await createFlyBuildContext(sandbox, publishDir, flyAppName, deployEnv.FLY_REGION, () => send({ phase: "bundle-transfer", message: "Transferring the build…" }));

    const fly = createFlyCli(deployEnv.FLY_API_TOKEN);
    send({ phase: "fly-launching", message: "Preparing the production environment…" });
    deployLog("preparing fly app");
    createdHere = await ensureFlyApp(fly, flyAppName, deployEnv.FLY_ORG_SLUG, signal) === "created";
    // Both require the app, but neither depends on the other. Drain both
    // before cleanup so a failed allocation cannot race app destruction.
    const allocations = await Promise.allSettled([
      ensurePublicAddresses(fly, flyAppName, signal),
      ensureDataVolume(fly, flyAppName, deployEnv.FLY_REGION, signal),
    ]);
    for (const result of allocations) if (result.status === "rejected") throw result.reason;

    send({ phase: "fly-deploying", message: "Publishing the app…" });
    deployLog("starting fly deploy", { flyAppName });
    await deployToFly(fly, flyAppName, buildContext, send, signal);
  } catch (error) {
    // A first publish that never went live must not leave a billable app behind.
    const warning = await cleanup();
    if (signal.aborted) {
      send({ phase: "cancelled", message: "Publish cancelled" + warning, cancelled: true });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    const full = capacityDenied(message);
    deployLog("fly deploy failed", { reason: full ? "machine-capacity" : "release", cleanupPending: Boolean(warning) });
    send({ error: (full ? capacityMessage : "Publishing failed. Please try again later.") + warning });
    return;
  } finally {
    if (buildContext) await rm(buildContext, { recursive: true, force: true }).catch(() => {});
    void sandbox.commands.run(`rm -rf ${publishDir} ${publishDir}.tar.gz`, { timeoutMs: 15_000, requestTimeoutMs: 20_000 }).catch(() => {});
  }

  const deployedUrl = buildFlyAppPublicUrl(flyAppName, deployEnv.FLY_PUBLIC_APPS_DOMAIN);
  send({
    phase: "publish-verifying",
    message: "Checking that the public URL is reachable…",
  });
  try {
    const probe = await waitForPublicDeploymentReady(deployedUrl, {
      paths: publicReadinessPaths,
      playerPaths,
      signal,
      onFailure: reason => {
        deployLog("public check retry", { reason });
        send({ log: "[deploy] Public check: " + reason + ". Retrying…\n" });
      },
    });
    send({ phase: "saving-release", message: "Saving the live URL…" });
    deployLog("public deployment ready", {
      flyAppName,
      deployedUrl,
      attempts: probe.attempts,
      status: probe.status,
      checkedPaths: publicReadinessPaths.length,
    });
  } catch (e) {
    const warning = await cleanup();
    if (signal.aborted) {
      send({ phase: "cancelled", message: "Publish cancelled" + warning, cancelled: true });
      return;
    }
    resources.log.error({ err: e, sid: session.sessionId, flyAppName }, "public deployment readiness check failed");
    send({ error: "Public checks did not pass. This release was not confirmed." + warning });
    return;
  }
  return { deployedUrl, createdHere };
}
