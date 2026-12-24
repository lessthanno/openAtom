import type { AuthUser } from "@/common/guards/auth.guard";
import { type SessionRecord } from "@/lib/e2b-sessions";
import { randomBytes } from "node:crypto";
import { type StudioPublishResources } from "./resources";

export function buildWebAppSlug(resources: StudioPublishResources, name: string, seed: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "untitled";
  const suffix =
    seed
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase()
      .slice(0, 12) || randomBytes(4).toString("hex");
  return `${base}-${suffix}`;
}

export function stableRuntimeSidForAgent(resources: StudioPublishResources, session: SessionRecord): string {
  const runtimeSidRe = /^s_[a-f0-9]{16}$/;
  if (session.originSid && runtimeSidRe.test(session.originSid)) {
    return session.originSid;
  }
  if (runtimeSidRe.test(session.sessionId)) {
    return session.sessionId;
  }
  return "s_" + randomBytes(8).toString("hex");
}

export async function persistPublishedAppMetadata(
  resources: StudioPublishResources,
  args: {
    requestId: string;
    session: SessionRecord;
    user: AuthUser;
    buildSessionId: string | null;
    existingAgentId: string | null;
    flyAppName: string;
    deployedUrl: string;
  }
): Promise<{ agentId: string; name: string; description: string; updatedAt: Date }> {
  const buildSession = args.buildSessionId
    ? await resources.prisma.buildSession.findFirst({
        where: {
          id: args.buildSessionId,
          ...{ userId: args.user.id },
        },
        select: {
          id: true,
          title: true,
          builtAgentName: true,
          builtAgentDesc: true,
        },
      })
    : null;
  const buildSessionId = buildSession?.id ?? null;
  const name = buildSession?.builtAgentName?.trim() || buildSession?.title?.trim() || "untitled";
  const description = buildSession?.builtAgentDesc?.trim() || "";
  const sid = stableRuntimeSidForAgent(resources, args.session);
  const slug = buildWebAppSlug(resources, name, buildSessionId ?? args.requestId ?? sid);
  const now = new Date();
  const updatePatch = {
    name,
    description,
    icon: "🌐",
    productType: "web",
    template: "web",
    status: "PUBLISHED" as const,
    sourceType: "chat_builder",
    flyAppName: args.flyAppName,
    deployedUrl: args.deployedUrl,
    publishedAt: now,
    ...(buildSessionId ? { buildSessionId } : {}),
  };
  const createPatch = {
    sid,
    slug,
    name,
    description,
    icon: "🌐",
    productType: "web",
    template: "web",
    skillMd: "",
    status: "PUBLISHED" as const,
    creatorId: args.user.id,
    sourceType: "chat_builder",
    flyAppName: args.flyAppName,
    deployedUrl: args.deployedUrl,
    publishedAt: now,
    ...(buildSessionId ? { buildSessionId } : {}),
  };

  let agent: { id: string; slug: string; updatedAt: Date } | null = null;
  if (args.existingAgentId) {
    agent = await resources.prisma.agent
      .update({
        where: { id: args.existingAgentId },
        data: updatePatch,
        select: { id: true, slug: true, updatedAt: true },
      })
      .catch((err: unknown) => {
        resources.log.warn({ err, agentId: args.existingAgentId, buildSessionId }, "failed to update existing published app metadata; falling back to upsert");
        return null;
      });
  }

  if (!agent && buildSessionId) {
    agent = await resources.prisma.agent.upsert({
      where: { buildSessionId },
      update: updatePatch,
      create: createPatch,
      select: { id: true, slug: true, updatedAt: true },
    });
  }

  if (!agent) {
    agent = await resources.prisma.agent.upsert({
      where: { sid },
      update: updatePatch,
      create: createPatch,
      select: { id: true, slug: true, updatedAt: true },
    });
  }

  if (buildSessionId) {
    await resources.prisma.buildSession.update({
      where: { id: buildSessionId },
      data: {
        builtAgentId: agent.id,
        builtAgentSlug: agent.slug,
        builtAgentName: name,
        builtAgentDesc: description,
        builtAgentUrl: args.deployedUrl,
      },
    });
  }

  return { agentId: agent.id, name, description, updatedAt: agent.updatedAt };
}

export async function resolveDeployIdentity(
  resources: StudioPublishResources,
  requestId: string,
  session: SessionRecord,
  owner?: AuthUser
): Promise<{
  agentId: string | null;
  agentSid: string | null;
  buildSessionId: string | null;
  status: string | null;
  flyAppName: string | null;
  deployedUrl: string | null;
}> {
  const runtimeSidRe = /^s_[a-f0-9]{16}$/;
  const buildSessionOr: Array<{ id: string } | { runtimeSessionId: string }> = [
    { id: requestId },
    { runtimeSessionId: requestId },
    { runtimeSessionId: session.sessionId },
  ];
  if (session.originSid) buildSessionOr.push({ runtimeSessionId: session.originSid });

  const buildSession = await resources.prisma.buildSession
    .findFirst({
      where: {
        ...(owner ? { userId: owner.id } : {}),
        OR: buildSessionOr,
      },
      select: {
        id: true,
        builtAgentId: true,
        builtAgentUrl: true,
      },
      orderBy: { updatedAt: "desc" },
    })
    .catch(() => null);

  const byBuiltAgentId = buildSession?.builtAgentId
    ? await resources.prisma.agent
        .findFirst({
          where: {
            ...(owner ? { creatorId: owner.id } : {}),
            id: buildSession.builtAgentId,
          },
          select: {
            id: true,
            sid: true,
            buildSessionId: true,
            status: true,
            flyAppName: true,
            deployedUrl: true,
          },
        })
        .catch(() => null)
    : null;
  const byBuildSession =
    !byBuiltAgentId && buildSession?.id
      ? await resources.prisma.agent
          .findFirst({
            where: {
              ...(owner ? { creatorId: owner.id } : {}),
              buildSessionId: buildSession.id,
            },
            select: {
              id: true,
              sid: true,
              buildSessionId: true,
              status: true,
              flyAppName: true,
              deployedUrl: true,
            },
          })
          .catch(() => null)
      : null;
  const stableSid =
    session.originSid && runtimeSidRe.test(session.originSid) ? session.originSid : runtimeSidRe.test(session.sessionId) ? session.sessionId : null;
  const bySid =
    !byBuiltAgentId && !byBuildSession && stableSid
      ? await resources.prisma.agent
          .findFirst({
            where: {
              ...(owner ? { creatorId: owner.id } : {}),
              sid: stableSid,
            },
            select: {
              id: true,
              sid: true,
              buildSessionId: true,
              status: true,
              flyAppName: true,
              deployedUrl: true,
            },
          })
          .catch(() => null)
      : null;
  const byRequestId =
    !byBuiltAgentId && !byBuildSession && !bySid
      ? await resources.prisma.agent
          .findFirst({
            where: {
              ...(owner ? { creatorId: owner.id } : {}),
              id: requestId,
            },
            select: {
              id: true,
              sid: true,
              buildSessionId: true,
              status: true,
              flyAppName: true,
              deployedUrl: true,
            },
          })
          .catch(() => null)
      : null;

  const agent = byBuiltAgentId ?? byBuildSession ?? bySid ?? byRequestId;
  const buildSessionDeployUrl = buildSession?.builtAgentUrl && !/\.e2b\.app\b/i.test(buildSession.builtAgentUrl) ? buildSession.builtAgentUrl : null;
  const agentHasLiveDeploy = Boolean(agent?.deployedUrl && !/\.e2b\.app\b/i.test(agent.deployedUrl));
  // DRAFT + deployedUrl is a valid "live but not listed on Discover" state.
  // Treat only rows with no deploy URL as offline, otherwise redeploying an
  // unlisted app would create a new Fly app/domain instead of reusing it.
  const agentIsOffline = Boolean(agent && agent.status !== "PUBLISHED" && !agentHasLiveDeploy);
  const agentFlyAppName = agentIsOffline ? null : (agent?.flyAppName ?? null);
  const agentDeployedUrl = agentIsOffline ? null : (agent?.deployedUrl ?? null);
  const sessionDeployedUrl = agentIsOffline ? null : session.deployedUrl;
  const deployedUrl = agentDeployedUrl ?? buildSessionDeployUrl ?? sessionDeployedUrl ?? null;
  const derivedFlyAppName = deployedUrl && !/\.e2b\.app\b/i.test(deployedUrl) ? (deployedUrl.match(/^https:\/\/([^.]+)\./)?.[1] ?? null) : null;
  return {
    agentId: agent?.id ?? null,
    agentSid: agent?.sid ?? stableSid,
    buildSessionId: agent?.buildSessionId ?? buildSession?.id ?? null,
    status: agent?.status ?? null,
    flyAppName: agentFlyAppName ?? derivedFlyAppName ?? (deployedUrl ? (session.flyAppName ?? null) : null),
    deployedUrl,
  };
}
