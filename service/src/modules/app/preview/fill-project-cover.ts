import { localStage } from "../local-stage";
import type { Sandbox } from "e2b";
import { getActiveTurn } from "@/lib/session-events";
import { claimMissingCover, saveProjectCover } from "@/lib/project-cover";
import { captureLiveCover } from "../capture-live-cover";
import type { PreviewResources } from "./resources";

// Called only after the editor's own probe or recovery has returned a live
// handle. A failed capture must never cause a connection, retry or wake-up.
export async function fillPreviewCover(
  resources: PreviewResources,
  sandbox: Sandbox,
  userId: string,
  sid: string,
  runtimeSessionId: string,
  previewUrl: string
) {
  let stage = "lookup";
  const started = performance.now();
  const report = (outcome: string) => {
    void localStage(sid, "cover-" + outcome, Math.round(performance.now() - started));
    resources.log?.info?.({ event: "studio_cover", sid, outcome }, "Project cover");
  };
  try {
    const currentSnapshot = async () => {
      const session = await resources.prisma.buildSession.findFirst({
        where: { id: sid, userId, runtimeSessionId },
        select: { appSnapshots: {
          where: { note: { startsWith: "draft @" } },
          orderBy: { sourceRevision: "desc" },
          take: 1,
          select: { id: true, cover: { select: { snapshotId: true } } },
        } },
      });
      const latest = session?.appSnapshots[0];
      if (!session || !latest) report(session ? "missing-draft" : "runtime-mismatch");
      return latest?.cover ? undefined : latest?.id;
    };
    const snapshot = await currentSnapshot();
    if (!snapshot) return;
    stage = "claim";
    if (await getActiveTurn(runtimeSessionId)) return report("busy");
    if (!(await claimMissingCover(userId, sid, snapshot))) return;
    stage = "capture";
    const image = await captureLiveCover(sandbox, previewUrl, (code) => { stage = code; });
    if (!image) return report(stage);
    stage = "recheck";
    if (await getActiveTurn(runtimeSessionId) || await currentSnapshot() !== snapshot) return report("stale");
    stage = "save";
    await saveProjectCover(resources.prisma, userId, sid, snapshot, image, true);
    report("saved");
  } catch {
    report(stage + "-failed");
    // Redis, database and screenshot errors are optional. A later editor
    // visit can try again once the short duplicate-event window expires.
  }
}
