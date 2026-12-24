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
  id: string;
  user: AuthUser;
  deployedUrl: string;
  durableBuildSessionId: string | null;
  existingAgentId: string | null;
}) {
  await setDeployInfo(session.sessionId, { flyAppName, deployedUrl });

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
    resources.log.error({ err: e, sid: session.sessionId, flyAppName, deployedUrl }, "platform publish metadata persist failed");
    // Do not lose source recovery just because the public Agent metadata
    // write failed. AppSnapshot can be linked by BuildSession alone, so
    // save the tarball before returning the publish-state error.
    await resources.snapshots
      .archiveAndPersistApp(sandbox, session, {
        flyAppName,
        deployedUrl,
        userId: user?.id,
        buildSessionId: durableBuildSessionId,
      })
      .catch((archiveErr: unknown) => {
        resources.log.error(
          { err: archiveErr, sid: session.sessionId, flyAppName, deployedUrl },
          "snapshot persist after publish metadata failure also failed"
        );
      });
    send({
      error: `The app was deployed to ${deployedUrl}, but publish state was not saved. Publish again.`,
    });
    return;
  }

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
    // Write builtAgentId + builtAgentUrl to the BuildSession row so that
    // a page refresh immediately shows the "already published" state.
    // `id` is the studio SID === BuildSession.id (frontend-generated).
    if (durableBuildSessionId) {
      await resources.prisma.buildSession
        .update({
          where: { id: durableBuildSessionId },
          data: {
            builtAgentId: result.agentId,
            builtAgentUrl: deployedUrl,
            ...(result.name ? { builtAgentName: result.name } : {}),
            ...(result.description ? { builtAgentDesc: result.description } : {}),
          },
        })
        .catch((e: unknown) => {
          resources.log.warn(`Failed to update BuildSession after deploy: ${String(e)}`);
        });
    }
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
