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
  let buildContext: string | null = null;
  let flyAppTouched = false;

  try {
    send({ phase: "packaging", message: "Packaging the app…" });
    const deliveryManifest = await sandbox.files.read(`${publishDir}/.atoms-delivery.json`, { format: "text" }).catch(() => null);
    publicReadinessPaths = extractPublicReadinessPathsFromDeliveryManifest(deliveryManifest);
    buildContext = await createFlyBuildContext(sandbox, publishDir, flyAppName, deployEnv.FLY_REGION);

    const fly = createFlyCli(deployEnv.FLY_API_TOKEN);
    send({ phase: "fly-launching", message: "Preparing the production environment…" });
    deployLog("preparing fly app", { flyAppName, org: deployEnv.FLY_ORG_SLUG });
    flyAppTouched = true;
    await ensureFlyApp(fly, flyAppName, deployEnv.FLY_ORG_SLUG, signal);
    await ensurePublicAddresses(fly, flyAppName, signal);
    await ensureDataVolume(fly, flyAppName, deployEnv.FLY_REGION, signal);

    send({ phase: "fly-deploying", message: "Publishing the app…" });
    deployLog("starting fly deploy", { flyAppName });
    await deployToFly(fly, flyAppName, buildContext, send, signal);
  } catch (error) {
    // A first publish that never went live must not leave a billable app behind.
    if (isFirstDeploy && flyAppTouched) await destroyFlyApp(resources, flyAppName);
    if (signal.aborted) {
      send({ phase: "cancelled", message: "Publish cancelled", cancelled: true });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    deployLog("fly deploy failed", { error: message });
    send({ error: message });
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
    const probe = await waitForPublicDeploymentReady(deployedUrl, { paths: publicReadinessPaths });
    deployLog("public deployment ready", {
      flyAppName,
      deployedUrl,
      attempts: probe.attempts,
      status: probe.status,
      paths: publicReadinessPaths,
    });
  } catch (e) {
    resources.log.error({ err: e, sid: session.sessionId, flyAppName, deployedUrl }, "public deployment readiness check failed");
    send({
      error: "Deploy finished, but the public URL is not reachable yet, so the app was not marked published. Publish again.",
    });
    return;
  }
  return deployedUrl;
}
