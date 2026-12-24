import { describe, expect, it } from "vitest";

import {
  isStudioRuntimeBootPhase,
  isStudioPreviewRuntimeFailure,
  studioFileActivityPhase,
  parseStudioLivePhase,
  resolvePhaseAfterVerifiedPreview,
  studioPreviewLoadingCopy,
} from "@/lib/studioLivePhase";

describe("studioLivePhase", () => {
  it("uses stable service phase codes instead of shell output or narration", () => {
    const stages = ["connecting-sandbox", "creating-sandbox", "restoring-source", "installing-deps", "starting-preview", "loading-preview"];
    const copies = stages.map((code) => studioPreviewLoadingCopy("raw shell output", "zh", "environment", code).detail);
    expect(copies).toEqual([
      "Connecting to sandbox…",
      "Starting sandbox…",
      "Restoring files and dependencies…",
      "Installing dependencies…",
      "Starting preview server…",
      "Loading page…",
    ]);
    expect(studioPreviewLoadingCopy("private narration", "en", "files", "agent_thinking").detail).toBe("Waiting for the first page…");
    expect(studioPreviewLoadingCopy("private narration", "en", "environment", "__proto__").detail).toBe("Preparing environment…");
  });
  it("never presents model thinking as preview environment progress", () => {
    for (const phase of [undefined, "", "Thinking…", "Working…", "Calling Atoms team…"]) {
      expect(studioPreviewLoadingCopy(phase, "en").detail).toBe("Loading preview…");
      expect(studioPreviewLoadingCopy(phase, "zh").detail).toBe("Loading preview…");
      expect(studioPreviewLoadingCopy(phase, "en", "environment").detail).toBe("Preparing environment…");
      expect(studioPreviewLoadingCopy(phase, "zh", "files").detail).toBe("Waiting for the first page…");
    }
    expect(studioPreviewLoadingCopy("Booting sandbox…", "zh", "environment").detail).toBe("Preparing environment…");
    expect(studioPreviewLoadingCopy("Writing app/page.tsx…", "en", "files").detail).toBe("Waiting for the first page…");
  });
  it("keeps right-side status stable across narration and individual file events", () => {
    for (const phase of ["Thinking…", "Writing app/page.tsx…", "Updated app/page.tsx", "I will build the price display first."]) {
      expect(studioPreviewLoadingCopy(phase, "zh", "files")).toEqual({ title: "Waiting for the first page…", detail: "Waiting for the first page…" });
    }
    expect(studioPreviewLoadingCopy("Starting preview…", "zh", "files").detail).toBe("Loading preview…");
  });
  it("updates real file activity without overwriting environment boot", () => {
    expect(studioFileActivityPhase("Thinking…", "app/page.tsx", "pending")).toBe("Writing app/page.tsx…");
    expect(studioFileActivityPhase("Writing app/page.tsx…", "app/page.tsx", "done")).toBe("Updated app/page.tsx");
    expect(studioFileActivityPhase("Starting preview…", "frontend/src/App.tsx", "done")).toBe("Starting preview…");
  });

  it("routes only runtime terminal failures to Preview", () => {
    expect(isStudioPreviewRuntimeFailure("STUDIO_RUNTIME_INTERRUPTED")).toBe(true);
    expect(isStudioPreviewRuntimeFailure("STUDIO_RUN_FAILED", "source-restore")).toBe(true);
    expect(isStudioPreviewRuntimeFailure("MODEL_PROVIDER_UNAVAILABLE", "planning")).toBe(false);
    expect(isStudioPreviewRuntimeFailure("QUOTA_INSUFFICIENT", "admission")).toBe(false);
    expect(isStudioPreviewRuntimeFailure("STUDIO_VERIFICATION_FAILED", "verification")).toBe(false);
    expect(isStudioPreviewRuntimeFailure()).toBe(false);
  });
  it("keeps preview boot copy instead of collapsing it to Thinking", () => {
    expect(parseStudioLivePhase("Starting Next.js dev server", "en", false).text).toBe("Starting preview…");
    expect(parseStudioLivePhase("Starting preview…", "zh", false).text).toBe("Starting preview…");
    expect(isStudioRuntimeBootPhase("Starting preview…")).toBe(true);
    expect(isStudioRuntimeBootPhase("Thinking…")).toBe(false);
  });

  it("uses the same boot sentence on the Preview overlay", () => {
    expect(studioPreviewLoadingCopy("Starting preview…", "zh")).toEqual({
      title: "Loading preview…",
      detail: "Loading preview…",
    });
  });

  it("clears Connecting overlay copy after a verified preview URL", () => {
    expect(isStudioRuntimeBootPhase("Connecting to sandbox…")).toBe(true);
    expect(isStudioRuntimeBootPhase("Opening sandbox + restoring source…")).toBe(true);
    expect(studioPreviewLoadingCopy("Connecting to sandbox…", "en")).toEqual({
      title: "Preparing environment…",
      detail: "Preparing environment…",
    });
    expect(resolvePhaseAfterVerifiedPreview("Connecting to sandbox…")).toBe("");
    expect(resolvePhaseAfterVerifiedPreview("Opening sandbox + restoring source…")).toBe("");
    expect(resolvePhaseAfterVerifiedPreview("Starting preview…")).toBe("");
    expect(resolvePhaseAfterVerifiedPreview("Loading preview…")).toBe("");
    expect(resolvePhaseAfterVerifiedPreview("Working…")).toBe("Working…");
    expect(resolvePhaseAfterVerifiedPreview("Connecting to sandbox…", true)).toBe("Connecting to sandbox…");
  });
});
