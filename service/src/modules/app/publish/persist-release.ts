import { destroyFlyApp } from "./teardown";
import type { AuthUser } from "@/common/guards/auth.guard";
import { type SseSend } from "@/lib/app-runtime";
import { setDeployInfo } from "@/lib/e2b-sessions";
import { type StudioPublishResources } from "./resources";
import { persistPublishedAppMetadata } from "./deployment-identity";

import type { Sandbox } from "e2b";
import type { SessionRecord } from "@/lib/e2b-sessions";
export async function persistRelease({
  resources,
  sandbox,
  session,
  send,
  deployLog,
  flyAppName,
  isFirstDeploy,
  createdHere,
  id,
  user,
  deployedUrl,
  durableBuildSessionId,
  existingAgentId,
}: {
  resources: StudioPublishResources;
  sandbox: Sandbox;
  session: SessionRecord;
  send: SseSend;
  deployLog: (message: string, extra?: Record<string, unknown>) => void;
  flyAppName: string;
  isFirstDeploy: boolean;
  createdHere: boolean;
  id: string;
  user: AuthUser;
  deployedUrl: string;
  durableBuildSessionId: string | null;
  existingAgentId: string | null;
}) {

  // Platform publish is not merely a source snapshot. As soon as Fly
  // returns success, create/update the canonical Agent row and link it
  // to the BuildSession before telling the client "deployed". Snapshot
  // archiving can still run best-effort afterwards, but /apps and
  // Discover must already see this app as PUBLISHED.
  let publishedAgent: {
    agentId: string;
    name: string;
    description: string;
    updatedAt: Date;
  };
  try {
    publishedAgent = await persistPublishedAppMetadata(resources, {
      requestId: id,
      session,
      user: user,
      buildSessionId: durableBuildSessionId,
      existingAgentId,
      flyAppName,
      deployedUrl,
    });
  } catch (e) {
    resources.log.error({ sid: session.sessionId, flyAppName, kind: e instanceof Error ? e.name : "unknown" }, "publish metadata transaction failed");
    // A disconnect at commit may hide a successful write. Never remove a live
    // release or an existing site's volume when ownership is uncertain.
    let warning = "";
    if (createdHere && isFirstDeploy) {
      const linked = await resources.prisma.agent.count({ where: { flyAppName } }).catch(() => null);
      const cleaned = linked === 0 && await destroyFlyApp(resources, flyAppName).catch(() => null);
      if (!cleaned || !cleaned.ok) {
        warning = " Check Fly before retrying. Cleanup could not be confirmed.";
        resources.log.warn({ flyAppName }, "first publish cleanup not confirmed");
      }
    }
    send({ error: "Could not confirm the saved publish status." + warning });
    return;
  }

  // Redis is a view of the committed release, never the authority.
  await setDeployInfo(session.sessionId, { flyAppName, deployedUrl }).catch(() => {
    resources.log.warn({ sid: session.sessionId }, "publish cache update failed");
  });

  // CRITICAL: tell the client deploy is done after Fly and the public
  // edge both confirmed readiness. The snapshot persistence below
  // can take 30-60s (tar in sandbox + MySQL insert of multi-MB blob)
  // and is purely best-effort. If we put `deployed` AFTER it, a slow
  // archive leaves the UI stuck on "publishing" forever even though
  // the user's app is already serving traffic.
  send({
    deployed: {
      url: deployedUrl,
      flyAppName,
      firstDeploy: isFirstDeploy,
    },
  });
  deployLog("deploy completed", {
    flyAppName,
    deployedUrl,
    firstDeploy: isFirstDeploy,
  });

  // ── Persist source snapshot + AppProject row (best-effort) ──
  // Why: user can close the tab, sandbox gets GC'd later, then they click
  // this app in /apps → service re-creates a sandbox + extracts this
  // snapshot → preview comes back. See schema.prisma AppProject/AppSnapshot.
  send({
    phase: "archiving",
    message: "Saving this published version…",
  });
  try {
    const result = await resources.snapshots.archiveAndPersistApp(sandbox, session, {
      flyAppName,
      deployedUrl,
      userId: user?.id,
      buildSessionId: durableBuildSessionId,
      name: publishedAgent.name,
      description: publishedAgent.description,
      existingAgentId: publishedAgent.agentId,
    });
    send({
      type: "agent_persisted",
      agentId: result.agentId,
      snapshotId: result.snapshotId,
      name: result.name,
      description: result.description,
    });
  } catch (e) {
    // Non-fatal — deploy already succeeded. Log + keep going; user's app
    // still works at deployedUrl, they just lose "reopen in Studio".
    resources.log.error({ err: e, sid: session.sessionId }, "snapshot persist failed");
    send({
      log: `⚠ Snapshot save failed. Publish itself succeeded but "Reopen editor" may not work later: ${e instanceof Error ? e.message : String(e)}\n`,
    });
  }
}
