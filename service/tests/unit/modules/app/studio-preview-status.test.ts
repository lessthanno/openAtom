import { describe, expect, it } from "vitest";

import { shouldRejectStudioDefaultScaffold, shouldTreatDefaultScaffoldAsStale, studioPreviewRestoreHint } from "@/modules/app/studio-preview-status";

describe("studioPreviewRestoreHint", () => {
  it("asks the client to restore a snapshot when durable source exists", () => {
    expect(studioPreviewRestoreHint(true)).toEqual({
      recoverable: true,
      nextAction: "RESTORE_SNAPSHOT",
      guidance: "Restore the latest saved snapshot.",
    });
  });

  it("asks the client to rebuild when no snapshot exists", () => {
    expect(studioPreviewRestoreHint(false)).toEqual({
      recoverable: false,
      nextAction: "REBUILD_FROM_CONVERSATION",
      guidance: "No saved source snapshot exists. Rebuild from the saved conversation to create a recoverable version.",
    });
  });

  it("does not treat the starter scaffold as stale while a build turn is still running", () => {
    expect(shouldTreatDefaultScaffoldAsStale(true)).toBe(false);
    expect(shouldRejectStudioDefaultScaffold({ activeTurn: true, turnCount: 1, hasPersistedBuild: false })).toBe(false);
    expect(shouldRejectStudioDefaultScaffold({ activeTurn: false, turnCount: 1, hasPersistedBuild: false })).toBe(true);
    expect(shouldRejectStudioDefaultScaffold({ activeTurn: false, turnCount: 0, hasPersistedBuild: false })).toBe(false);
  });
});
