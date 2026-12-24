import type { AuthUser } from "@/common/guards/auth.guard";
import { loadStudioLimits } from "@/config/limits";
import { BadRequestException } from "@nestjs/common";
import { type StudioPublishResources } from "./resources";

export async function assertPublishedAgentLimit(
  resources: StudioPublishResources,
  user: AuthUser | undefined,
  opts: { excludeAgentId?: string | null } = {}
): Promise<void> {
  if (!user) return;
  const { publishedAppsPerVisitor, publishedAppsGlobal } = loadStudioLimits();
  const [mine, all] = await Promise.all([
    countPublishedStudioAppSlots(resources, user.id, opts.excludeAgentId),
    resources.prisma.agent.count({ where: { deployedUrl: { not: null }, ...(opts.excludeAgentId ? { id: { not: opts.excludeAgentId } } : {}) } }),
  ]);
  if (mine >= publishedAppsPerVisitor) {
    throw new BadRequestException({
      code: "PUBLISH_LIMIT_REACHED",
      message: `Each visitor can publish at most ${publishedAppsPerVisitor} app${publishedAppsPerVisitor === 1 ? "" : "s"} at a time. Unpublish an existing app first.`,
    });
  }
  if (all >= publishedAppsGlobal) {
    throw new BadRequestException({
      code: "SITE_PUBLISH_LIMIT_REACHED",
      message: "This site has no remaining publish slots. Try again later. Preview is unaffected.",
    });
  }
}

export async function countPublishedStudioAppSlots(resources: StudioPublishResources, userId: string, excludeAgentId?: string | null): Promise<number> {
  const sessions = await resources.prisma.buildSession.findMany({
    where: { userId, buildType: "app" },
    select: {
      id: true,
      builtAgentId: true,
      builtAgentSlug: true,
    },
  });
  if (sessions.length === 0) return 0;

  const sessionIds = sessions.map((session) => session.id);
  const refs = Array.from(
    new Set(
      sessions.flatMap((session) => [session.builtAgentId, session.builtAgentSlug]).filter((value): value is string => Boolean(value && value !== "local"))
    )
  );
  const linkedAgentOr: Array<Record<string, unknown>> = [{ buildSessionId: { in: sessionIds } }];
  if (refs.length > 0) {
    linkedAgentOr.push({ id: { in: refs } }, { sid: { in: refs } }, { slug: { in: refs } });
  }

  return resources.prisma.agent.count({
    where: {
      creatorId: userId,
      productType: "web",
      ...(excludeAgentId ? { id: { not: excludeAgentId } } : {}),
      AND: [
        { OR: linkedAgentOr },
        {
          OR: [{ status: "PUBLISHED" }, { deployedUrl: { not: null } }],
        },
      ],
    },
  });
}
