import { describe, expect, it, vi } from "vitest";
import { applyPreviewEvent } from "@/components/chat/workspace/apply-preview-event";
import { applyTerminalEvent } from "@/components/chat/workspace/apply-terminal-event";
import {
  resolveStudioPreviewProjection,
  shouldBlockStudioPreviewInteraction,
  shouldShowStudioPreviewContinuityOverlay,
} from "@/components/chat/workspace/preview-view";

const url = "https://preview.example.test";
const frame = { hasDisplayedPreview: true, previewReady: true, isRestoring: false, previewPauseReason: null };

function fixture(previous: boolean) {
  const state = {
    iframeUrlRef: { current: url },
    runtimeSidRef: { current: "runtime" },
    setIsRestoring: vi.fn(),
    setPreviewRuntimePhase: vi.fn(),
    displayedPreviewUrlRef: { current: previous ? url : null },
    previewReadyRef: { current: previous },
    verifiedPreviewRef: { current: previous },
    turnHadVerifiedPreviewRef: { current: new Map([["t", previous]]) },
    historyRef: { current: [] },
    pendingCompletionSummariesRef: { current: new Map() },
    lifecycleRef: { current: { attempt: { turnId: "t" } } },
    lastBuildTerminalRef: { current: null },
    lastPreviewBootPhase: { current: "" },
    previewStatusSeqRef: { current: 0 },
    preserveLoadedPreviewDuringRestart: vi.fn(),
    setPreviewReady: vi.fn(),
    setPreviewVersion: vi.fn(),
    setIframeUrl: vi.fn(),
    dispatchLifecycle: vi.fn(),
    raiseStudioProblem: vi.fn(),
    raiseLocalProblem: vi.fn(),
  };
  const stub = new Proxy(state, {
    get(target, key) {
      if (!(key in target)) Reflect.set(target, key, String(key).endsWith("Ref") ? { current: null } : vi.fn());
      return Reflect.get(target, key);
    },
  }) as unknown as Parameters<typeof applyTerminalEvent>[0];
  const start = () => applyPreviewEvent(stub, { phase: "starting-preview" }, { previewUrlRef: { current: url } } as Parameters<typeof applyPreviewEvent>[2]);
  const fail = (error = "Verification failed") => applyTerminalEvent(stub, { type: "turn_completed", terminalStatus: "failed", error }, "t", "t");
  const complete = () => applyTerminalEvent(stub, {
    type: "turn_completed", terminalStatus: "completed", source: { kind: "snapshot" },
  } as Parameters<typeof applyTerminalEvent>[1], "t", "t");
  return { state, start, fail, complete };
}

describe("preview continuity", () => {
  it("keeps a first build already on screen when verification fails", () => {
    const { state, fail } = fixture(true);
    state.turnHadVerifiedPreviewRef.current.set("t", false);
    fail();
    expect(state.setIframeUrl).not.toHaveBeenCalled();
    expect(state.raiseStudioProblem.mock.calls[0]![0].message).toContain("unverified");
    expect(state.lastBuildTerminalRef.current).toBe("failed");
  });
  it("waits for the initial status probe without flashing Preview unavailable after success", () => {
    const { state, complete } = fixture(false);
    state.iframeUrlRef.current = "/";
    complete();
    expect(state.setIsRestoring).toHaveBeenCalledWith(true);
    expect(state.setPreviewRuntimePhase).toHaveBeenCalledWith("loading-preview");
    expect(resolveStudioPreviewProjection({ isRestoring: true, hasCompletedBuild: true }).view).toBe("restoring");
    const next = fixture(true);
    next.complete();
    expect(next.state.setIsRestoring).not.toHaveBeenCalledWith(true);
  });

  it("keeps a rendered page interactive across follow-up boot phases", () => {
    const { state, start } = fixture(true);
    start();
    expect(state.preserveLoadedPreviewDuringRestart).not.toHaveBeenCalled();
    expect(state.setIframeUrl).not.toHaveBeenCalled();
    expect(state.setPreviewReady).not.toHaveBeenCalled();
    expect(resolveStudioPreviewProjection({ ...frame, hasPreviewUrl: true, runtimeBooting: true, loading: true }).view).toBe("ready");
    expect(shouldBlockStudioPreviewInteraction(frame)).toBe(false);
  });

  it("keeps real reconnects inert and visible, leaving the overlay for explicit refresh", () => {
    const paused = { ...frame, previewReady: false, previewPauseReason: "reconnecting" as const };
    expect(shouldBlockStudioPreviewInteraction(paused)).toBe(true);
    expect(shouldShowStudioPreviewContinuityOverlay({
      ...paused, previewInteractionBlocked: true, hasPreviewProblem: false, previewRefreshing: false,
    })).toBe(false);
    expect(shouldShowStudioPreviewContinuityOverlay({
      ...frame, previewInteractionBlocked: false, hasPreviewProblem: false, previewRefreshing: true,
    })).toBe(true);
  });

  it("reports verification failure without reloading the page or marking the turn complete", () => {
    const { state, start, fail } = fixture(true);
    start();
    fail();
    const problem = state.raiseStudioProblem.mock.calls[0]![0];
    expect(problem.code).toBe("PREVIEW_VERIFICATION_INCOMPLETE");
    expect(problem.message).toContain("unverified");
    expect(state.lastBuildTerminalRef.current).toBe("failed");
    expect(state.dispatchLifecycle).toHaveBeenCalledWith({ type: "preview-state", preview: { verification: "incomplete" } });
    expect(state.setIframeUrl).not.toHaveBeenCalled();
    expect(state.setPreviewVersion).not.toHaveBeenCalled();
    expect(resolveStudioPreviewProjection({ ...frame, hasPreviewUrl: true, previewProblem: problem })).toEqual({ view: "ready", problem });
    expect(shouldBlockStudioPreviewInteraction({ ...frame, problem })).toBe(false);
    expect(shouldBlockStudioPreviewInteraction({ ...frame, problem, previewReady: false })).toBe(true);
  });

  it.each(["Verification failed", "Build failed"])("keeps a first-run failure visible and discards the scaffold (%s)", (error) => {
    const { state, start, fail } = fixture(false);
    start();
    expect(state.preserveLoadedPreviewDuringRestart).toHaveBeenCalled();
    state.verifiedPreviewRef.current = true;
    fail(error);
    expect(state.verifiedPreviewRef.current).toBe(false);
    expect(state.iframeUrlRef.current).toBe("/");
    const problem = (state.raiseStudioProblem.mock.calls[0] ?? state.raiseLocalProblem.mock.calls[0])![0];
    expect(resolveStudioPreviewProjection({ previewProblem: problem })).toEqual({ view: "reconnect-failed", problem });
  });
});
