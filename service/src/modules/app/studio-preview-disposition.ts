export type StudioPreviewDisposition =
  "preparing-runtime" | "waiting-first-source" | "starting" | "source-live" | "previous-live" | "stale" | "restore-failed" | "failed-no-source" | "unavailable";

export const STUDIO_PREVIEW_DISPOSITIONS: readonly StudioPreviewDisposition[] = [
  "preparing-runtime",
  "waiting-first-source",
  "starting",
  "source-live",
  "previous-live",
  "stale",
  "restore-failed",
  "failed-no-source",
  "unavailable",
];

export function isStudioPreviewDisposition(value: unknown): value is StudioPreviewDisposition {
  return typeof value === "string" && (STUDIO_PREVIEW_DISPOSITIONS as readonly string[]).includes(value);
}

export function previewDispositionFromReadiness(status: string | undefined): StudioPreviewDisposition {
  if (status === "default-scaffold") return "waiting-first-source";
  if (status === "starting-preview") return "starting";
  if (status === "ready") return "source-live";
  if (status === "port-closed") return "unavailable";
  if (status === "http-error" || status === "corrupt-preview-runtime") return "stale";
  return "preparing-runtime";
}
