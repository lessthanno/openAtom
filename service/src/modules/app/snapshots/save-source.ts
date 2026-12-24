import type { Prisma } from "@/db";
import { meaningfulProjectName } from "@/modules/app/studio-project-title";
import { runCaptured } from "@/lib/app-runtime";
import { type SessionRecord } from "@/lib/e2b-sessions";
import { Sandbox } from "e2b";
import { createHash, randomBytes } from "node:crypto";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { type StudioSnapshotResources } from "./resources";
import { isDefaultWebScaffold } from "./restore-candidates";
import { storeSourceSnapshot, pruneOlderDraftSnapshots } from "./store-source";

/**
 * Tar up /home/user/app (excluding node_modules / dist / pgdata / etc.),
 * read bytes out of the sandbox, and upsert an Agent row + new AppSnapshot.
 *
 * Called in TWO places:
 *   - End of Phase 2 (Impl done, code lives in sandbox) → status=DRAFT
 *   - End of deploy (Fly succeeded)                      → status=PUBLISHED
 *
 * `opts.userId` must be a valid User.id; without it the build would be orphaned.
 */
export async function archiveAndPersistApp(
  resources: StudioSnapshotResources,
  sandbox: Sandbox,
  session: SessionRecord,
  opts: {
    flyAppName?: string;
    deployedUrl?: string;
    status?: "DRAFT" | "PUBLISHED";
    name?: string;
    description?: string;
    userId?: string;
    buildSessionId?: string | null;
    existingAgentId?: string | null;
    /** The request that produced this version. */
    summary?: string;
    turnId?: string;
  } = {}
): Promise<{
  agentId: string;
  snapshotId: string;
  sourceRevision: number | null;
  contentHash: string;
  size: number;
  name: string;
  description: string;
}> {
  const status = opts.status ?? (opts.deployedUrl ? "PUBLISHED" : "DRAFT");
  const workDir = session.workDir ?? "/home/user/app";
  if (await isDefaultWebScaffold(resources, sandbox, workDir)) {
    throw new Error("Refusing to archive default web scaffold; generated app source is not present in the sandbox.");
  }

  // 1. Tar inside sandbox (source-only — like a git checkout; reopen path
  //    re-runs `npm install` before starting dev).
  //    CRITICAL: GNU tar requires --exclude BEFORE the target directory,
  //    otherwise the patterns are silently ignored and node_modules ends
  //    up in the archive (100+ MB → exceeds MySQL max_allowed_packet).
  const tarPath = `/tmp/atoms-snap-${session.sessionId}.tar.gz`;
  await runCaptured(
    sandbox,
    `cd /home/user && tar ` +
      `--exclude='app/node_modules' ` +
      `--exclude='app/.next' ` +
      `--exclude='app/frontend/dist' ` +
      `--exclude='app/backend/dist' ` +
      `--exclude='app/dist' ` +
      `--exclude='app/pgdata' ` +
      `--exclude='app/.harness-runtime' ` +
      `--exclude='app/.git' ` +
      `--exclude='app/.turbo' ` +
      `--exclude='app/package-lock.json' ` +
      `-czf ${tarPath} app`,
    { timeoutMs: E2B_MAX_TIMEOUT_MS, requestTimeoutMs: E2B_MAX_TIMEOUT_MS }
  );

  // 2. Download bytes
  const archiveBlob = await sandbox.files.read(tarPath, { format: "bytes" });
  const archive = Buffer.from(archiveBlob);
  const archiveSize = archive.length;
  if (!archiveSize) throw new Error("STUDIO_SNAPSHOT_MISSING");

  // 2a. Best-effort: read SKILL.md frontmatter so the /apps card shows a
  //     real name + description instead of "untitled / No description".
  //     SKILL.md is written by the Engineer agent before Phase 2 Impl.
  let derivedName: string | undefined;
  let derivedDesc: string | undefined;
  try {
    const skillRaw = await sandbox.files.read(`/home/user/app/SKILL.md`);
    const skillText = typeof skillRaw === "string" ? skillRaw : "";
    const nameMatch = skillText.match(/^name:\s*(.+)$/m);
    const descMatch = skillText.match(/^description:\s*(.+)$/m);
    if (nameMatch) derivedName = nameMatch[1].trim().replace(/^["']|["']$/g, "");
    if (descMatch) derivedDesc = descMatch[1].trim().replace(/^["']|["']$/g, "");
  } catch {
    // No SKILL.md yet (first turn before Engineer agent ran) — leave blank.
  }
  const page = await sandbox.files.read(workDir + "/frontend/index.html", { format: "text" }).catch(() => "");
  const pageTitle = String(page).match(/<title[^>]*>([^<]{1,90})<\/title>/i)?.[1]?.trim();
  const proposedName = meaningfulProjectName(opts.name, pageTitle, derivedName);
  const finalDesc = opts.description ?? derivedDesc;

  // 3. Resolve creatorId. AuthGuard on /api/app/* must already have
  //    populated opts.userId; if it didn't, refuse to write rather than
  //    attributing the Agent to a system user (the original bug — an
  //    orphan Agent the real user could never see on /apps even though
  //    /api/session listed the build session).
  if (!opts.userId) {
    throw new Error("archiveAndPersistApp: missing userId. /api/app/* endpoints must be auth-gated; refusing to write Agent.creatorId.");
  }
  const ownerExists = await resources.prisma.user.findUnique({
    where: { id: opts.userId },
    select: { id: true },
  });
  if (!ownerExists) {
    throw new Error(`archiveAndPersistApp: userId="${opts.userId}" not found in DB. Refusing to orphan Agent.`);
  }
  const creatorId = opts.userId;

  // Key the Agent row to the ORIGINAL sid (set when this sandbox was
  // restored from a prior snapshot). Otherwise every sandbox rebuild spins
  // up a fresh sessionId → new Agent row → `/apps` ends up with duplicate
  // "clock" cards that point at different Fly apps. With `originSid` we
  // always update the same Agent across reboots / reopens / republishes.
  //
  // SAFETY: Agent.sid MUST be a runtime sid (`s_<16 hex>`). Anything else
  // (cuid, BuildSession id, garbage from a recovery path) breaks the
  // /studio/app/<sid>/editor URL the /apps card later builds — `isStudioSid`
  // would reject it and bounce the user to "/" silently. If we somehow have
  // a non-runtime value here, fall back to a fresh runtime sid so the row
  // we write is at least openable. The orphan-Agent risk is preferable to
  // creating an Agent that the user can never reopen.
  const RUNTIME_SID_RE = /^s_[a-f0-9]{16}$/;
  let sid = session.originSid ?? session.sessionId;
  if (!RUNTIME_SID_RE.test(sid)) {
    const safer = "s_" + randomBytes(8).toString("hex");
    resources.log.warn(`archiveAndPersistApp: refused to write Agent.sid="${sid}" (not a runtime sid); generated ${safer} instead`);
    sid = safer;
  }
  // Derive a URL-safe slug. For web apps the slug must be globally unique
  // (Agent.slug @unique). Use sid as a disambiguator so multiple drafts of
  // "untitled" don't collide.
  const baseName = (proposedName || "untitled").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const slug = `${baseName}-${sid.slice(0, 8)}`;

  // 4. Resolve BuildSession.id for the new canonical FK. SessionRecord.sessionId
  //    is the *runtime* sid (`s_<16hex>`); BuildSession.id is the 12-hex
  //    studio sid the front-end generates. They live in BuildSession.runtimeSessionId.
  const matchedBuildSession = opts.buildSessionId
    ? await resources.prisma.buildSession.findFirst({
        where: { id: opts.buildSessionId, userId: creatorId },
        select: { id: true, title: true, builtAgentName: true },
      })
    : await resources.prisma.buildSession.findFirst({
        where: { runtimeSessionId: session.sessionId, userId: creatorId },
        select: { id: true, title: true, builtAgentName: true },
        orderBy: { updatedAt: "desc" },
      });
  const buildSessionId = matchedBuildSession?.id ?? null;

  // 5. Upsert Agent row keyed by `buildSessionId` (BuildSession-main-line).
  //    Same BuildSession across multiple sandbox rebuilds = same Agent row;
  //    each archive becomes another AppSnapshot under it (v1, v2, v3...).
  //    Without this, every sandbox rebuild created a fresh Agent (sid was
  //    the upsert key and changes per sandbox) — orphaning all but the
  //    first Agent's snapshots from the BuildSession-driven reads.
  //
  //    Fallback: if BuildSession lookup failed (race where front-end PUT
  //    hasn't written runtimeSessionId yet), fall back to the legacy
  //    upsert-by-sid path. New row may end up unlinked, but next archive
  //    after PUT lands will find the right BuildSession.
  const shouldLinkBuildSession = buildSessionId !== null;
  const existingLinkedAgent = buildSessionId
    ? await resources.prisma.agent
        .findFirst({
          where: { buildSessionId, creatorId },
          select: {
            name: true,
            status: true,
            deployedUrl: true,
            publishedAt: true,
          },
        })
        .catch(() => null)
    : null;
  const finalName = meaningfulProjectName(
    existingLinkedAgent?.name,
    matchedBuildSession?.builtAgentName,
    proposedName,
    matchedBuildSession?.title?.slice(0, 100)
  );
  const publishedAt = status === "PUBLISHED" ? new Date() : null;
  const shouldPreservePublishedLifecycle =
    status === "DRAFT" && Boolean(existingLinkedAgent?.status === "PUBLISHED" || existingLinkedAgent?.deployedUrl || existingLinkedAgent?.publishedAt);
  const lifecycleUpdatePatch = publishedAt
    ? { status: "PUBLISHED" as const, publishedAt }
    : shouldPreservePublishedLifecycle
      ? { status: "PUBLISHED" as const }
      : {};
  const updatePatch = {
    // A draft snapshot records editable source state. It must not demote an
    // already-published app back to DRAFT; the public lifecycle is separate
    // from the latest source snapshot note.
    // Also heals rows hit by the old bug: DRAFT plus deployedUrl/publishedAt.
    ...lifecycleUpdatePatch,
    ...(finalName ? { name: finalName } : {}),
    ...(finalDesc ? { description: finalDesc } : {}),
    ...(opts.flyAppName ? { flyAppName: opts.flyAppName } : {}),
    ...(opts.deployedUrl ? { deployedUrl: opts.deployedUrl } : {}),
  };
  const createPatch = {
    sid,
    slug,
    name: finalName || "untitled",
    description: finalDesc || "",
    icon: "🌐",
    productType: "web",
    skillMd: "",
    status,
    creatorId,
    sourceType: "chat_builder",
    ...(opts.flyAppName ? { flyAppName: opts.flyAppName } : {}),
    ...(opts.deployedUrl ? { deployedUrl: opts.deployedUrl } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(shouldLinkBuildSession ? { buildSessionId } : {}),
  } satisfies Prisma.AgentUncheckedCreateInput;
  let agent: { id: string } | null = null;
  if (opts.existingAgentId) {
    agent = await resources.prisma.agent.findFirst({
      where: {
        id: opts.existingAgentId,
        creatorId,
        ...(buildSessionId ? { buildSessionId } : {}),
      },
      select: { id: true },
    });
    if (!agent) {
      throw new Error(`archiveAndPersistApp: existing agent "${opts.existingAgentId}" does not belong to this build session.`);
    }
  }

  if (!agent) {
    try {
      agent = shouldLinkBuildSession
        ? await resources.prisma.agent.upsert({
            where: { buildSessionId: buildSessionId! },
            // sid is intentionally NOT updated — Agent.sid is the store-facing
            // stable identifier; sandbox sid changes per rebuild and writing it
            // would invalidate any prior link from outside this service.
            update: updatePatch,
            create: createPatch,
            select: { id: true },
          })
        : await resources.prisma.agent.upsert({
            where: { sid },
            update: updatePatch,
            create: createPatch,
            select: { id: true },
          });
    } catch (err) {
      if (!buildSessionId) throw err;
      resources.log.error({ err, buildSessionId, sid, status }, "agent upsert failed while archiving; writing build-session snapshot without agentId");
    }
  }

  if (!agent && !buildSessionId) {
    throw new Error("archiveAndPersistApp: cannot persist source snapshot without Agent or BuildSession.");
  }

  // 6. Insert snapshot — dual-write: agentId (legacy) + buildSessionId (new
  //    canonical). Phase 4 reads switch to buildSessionId; agentId is
  //    retired in Phase 5.
  const snap = await storeSourceSnapshot(resources, {
    agentId: agent?.id ?? null,
    buildSessionId,
    archive,
    archiveSize,
    note: `${status.toLowerCase()} @ ${new Date().toISOString()}${opts.turnId && /^[\w-]{1,128}$/.test(opts.turnId) ? "|turn=" + opts.turnId : ""}`,
    summary: opts.summary ?? null,
  });

  if (status === "DRAFT") {
    await pruneOlderDraftSnapshots(resources, {
      buildSessionId,
      agentId: agent?.id ?? null,
    });
  }

  return {
    agentId: agent?.id ?? buildSessionId!,
    snapshotId: snap.id,
    sourceRevision: snap.sourceRevision,
    contentHash: createHash("sha256").update(archive).digest("hex"),
    size: archiveSize,
    name: finalName || "untitled",
    description: finalDesc || "",
  };
}
