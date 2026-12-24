import type { WebBuildEvent } from "@atoms-demo/harness";
import { isStudioRuntimeBootPhase } from "@/lib/studioLivePhase";
import { nextStudioSandboxRecoveryAttempt } from "@/lib/studioRecovery";
import { type BuildEventState } from "./use-build-events";
import { type ApplyWebBuildEventOptions, phaseToDisplayText } from "./studio-runtime";

export function applyPreviewEvent(state: BuildEventState, j: WebBuildEvent, options: ApplyWebBuildEventOptions) {
  const {
    setLoading,
    setPhase,
    setPreviewRuntimePhase,
    setPreviewVersion,
    sandboxRecoverAttemptsRef,
    setIframeUrl,
    setPreviewReady,
    displayedPreviewUrlRef,
    isRestoring,
    setIsRestoring,
    setIsResumingLiveRun,
    setRuntimeSid,
    runtimeSidRef,
    setRuntimeState,
    iframeUrlRef,
    preserveLoadedPreviewDuringRestart,
    setPreviewUrlPendingLoad,
    appNameRef,
    keepWorkspaceTabsReady,
    lastPreviewBootPhase,
    ensureBuiltAgentForUrl,
    checkPreviewRuntimeRef,
    clearPreviewStatusPoll,
    setSystemNotice,
  } = state;
  if (j.phase) {
    setPreviewRuntimePhase(j.phase);
    const nextPhase = j.phase === "starting-preview" && displayedPreviewUrlRef.current === iframeUrlRef.current ? "" : phaseToDisplayText(j.phase, j.message);
    // Capture synchronously: phase + terminal can arrive in one React batch.
    if (isStudioRuntimeBootPhase(nextPhase)) lastPreviewBootPhase.current = nextPhase;
    if (j.phase === "publish-ready") {
      // This is emitted by a detached prebuild after the main turn ends;
      // don't leave the editor in a busy-looking phase.
      setLoading(false);
      setIsResumingLiveRun(false);
      setIsRestoring(false);
      setPhase("");
      setSystemNotice("");
    } else {
      setPhase(nextPhase);
      setSystemNotice(nextPhase);
    }
    // A progress event alone cannot invalidate a live frame. A real outage
    // still pauses the retained document through /status.
    if (j.phase === "starting-preview" && !(state.previewReadyRef.current && displayedPreviewUrlRef.current === iframeUrlRef.current)) {
      if (!preserveLoadedPreviewDuringRestart()) {
        setIframeUrl("/");
        setPreviewReady(false);
      }
    }
  }
  if (j.phase === "session-ready" || j.phase === "restored") {
    clearPreviewStatusPoll();
    // These phases only prove that the sandbox/session exists or that a
    // snapshot was unpacked. They do not prove that port 3000 serves the
    // restored app. Resetting the recovery guard here lets a bad restore
    // loop forever: restore -> session-ready -> status(stale) -> restore.
    // Recovery is reset only after /status verifies a live preview (or the
    // iframe has actually loaded it).
    sandboxRecoverAttemptsRef.current = nextStudioSandboxRecoveryAttempt(sandboxRecoverAttemptsRef.current, "sandbox-prepared");
  }
  if (j.sessionId) {
    runtimeSidRef.current = j.sessionId;
    setRuntimeSid(j.sessionId);
  }
  if (j.previewUrl && (j.phase === "session-ready" || j.phase === "restored")) {
    const url = j.previewUrl;
    setRuntimeState((prev) => (prev.previewUrl === url ? prev : { ...prev, previewUrl: url ?? null }));
    const e2bPreview = /\.e2b\.app\b/.test(url);
    // E2B preview URLs are runtime addresses with a short TTL. Stream replay
    // can contain an old `session-ready/restored` URL after a browser refresh;
    // only /status may promote E2B URLs into the iframe after reconnecting
    // the sandbox and probing port 3000.
    if (e2bPreview) {
      if (!isRestoring) {
        void checkPreviewRuntimeRef.current?.("stream");
      }
    } else if (/^https?:\/\//.test(url)) {
      options.previewUrlRef.current = url;
      setPreviewUrlPendingLoad(url);
      ensureBuiltAgentForUrl(url, {
        id: j.sessionId ?? runtimeSidRef.current ?? "local",
      });
    }
  }
  if (j.phase === "restored") {
    if (j.previewUrl && /\.e2b\.app\b/.test(j.previewUrl)) {
      // The URL was queued for a status probe above. Keep the existing
      // document until that probe establishes runtime availability.
      if (displayedPreviewUrlRef.current !== iframeUrlRef.current) setPreviewReady(false);
      if (!isRestoring) {
        void checkPreviewRuntimeRef.current?.("stream");
      }
      return true;
    }
    const url = options.previewUrlRef.current || iframeUrlRef.current;
    if (url && /^https?:\/\//.test(url)) {
      const restoredSessionId = j.sessionId || runtimeSidRef.current || "local";
      const restoredName = typeof j.appName === "string" && j.appName.trim() ? j.appName.trim() : appNameRef.current;
      const restoredDescription = typeof j.appDescription === "string" && j.appDescription.trim() ? j.appDescription.trim() : "Restored app";
      // Always use the E2B sandbox URL for the preview iframe.
      setPreviewUrlPendingLoad(url, { forcePending: true });
      setPreviewVersion((v) => v + 1);
      ensureBuiltAgentForUrl(url, {
        id: restoredSessionId,
        name: restoredName,
        description: restoredDescription,
      });
      keepWorkspaceTabsReady();
    }
  }
  return false;
}
