export type StudioPreviewNextAction = "RESTORE_SNAPSHOT" | "REBUILD_FROM_CONVERSATION";

export function shouldTreatDefaultScaffoldAsStale(activeTurn: boolean): boolean {
  // The first build bootstraps from the starter template. Rejecting that HTML
  // as stale would tell the editor the snapshot is missing while Claude is
  // still writing page.tsx.
  return !activeTurn;
}

export function shouldRejectStudioDefaultScaffold(input: { activeTurn: boolean; turnCount: number; hasPersistedBuild: boolean }): boolean {
  return shouldTreatDefaultScaffoldAsStale(input.activeTurn) && (input.turnCount > 0 || input.hasPersistedBuild);
}

export function studioPreviewRestoreHint(recoverable: boolean): {
  recoverable: boolean;
  nextAction: StudioPreviewNextAction;
  guidance: string;
} {
  return {
    recoverable,
    nextAction: recoverable ? "RESTORE_SNAPSHOT" : "REBUILD_FROM_CONVERSATION",
    guidance: recoverable
      ? "Restore the latest saved snapshot."
      : "No saved source snapshot exists. Rebuild from the saved conversation to create a recoverable version.",
  };
}
