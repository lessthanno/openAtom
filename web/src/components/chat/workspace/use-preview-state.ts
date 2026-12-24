import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import type { StudioEditorTab } from "@/lib/studioUrl";
import { normalizeRuntimeState, type StudioRuntimeState } from "@/lib/studioRuntimeState";
import { isStudioRuntimeBootPhase, localizeStudioPhase, resolvePhaseAfterVerifiedPreview } from "@/lib/studioLivePhase";
import { type WebStudioProps, type StudioSessionLoadFailure, stringValue } from "./session-data";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import { currentInteraction } from "./interaction-recovery";
import { buildPersistedRuntimeState } from "./session-persistence";
import { isHttpUrl, UI_LANGUAGE, isE2bPreviewUrl, isRuntimeSessionId } from "./studio-runtime";
import { resolveStudioPreviewProjection, shouldBlockStudioPreviewInteraction, shouldShowStudioPreviewContinuityOverlay, studioPreviewEmptyCopy } from "./preview-view";
import { stablePublishedUrl } from "./publish-state";

export function usePreviewState(
  state: WebStudioProps & { initialTab: StudioEditorTab } & ReturnType<typeof useSessionState> & ReturnType<typeof useWorkspaceState>
) {
  const {
    initialSid,
    serverSnapshot,
    sidRef,
    bootstrapped,
    loading,
    lifecycle,
    lifecycleView,
    clearPreviewRecoveryError,
    history,
    builtAgent,
    setBuiltAgent,
    phase,
    setPhase,
    setWorkspaceTabsReady,
    workspaceEstablishedRef,
    previewRefreshing,
    finishPreviewRefresh,
    appName,
  } = state;
  const streamRecoverUntilRef = useRef<number>(0);
  const sandboxRecoverAttemptsRef = useRef<number>(0);
  const previewStatusSeqRef = useRef(0);
  const [iframeUrl, setIframeUrl] = useState<string>("/");
  const [sourceOnlyPreview, setSourceOnlyPreview] = useState(false);
  const [previewReady, setPreviewReady] = useState<boolean>(false);
  const previewReadyRef = useRef(false);
  const [displayedPreviewUrl, setDisplayedPreviewUrl] = useState<string | null>(null);
  const displayedPreviewUrlRef = useRef<string | null>(null);
  const [previewPauseReason, setPreviewPauseReason] = useState<"publishing" | "reconnecting" | null>(null);
  useEffect(() => {
    previewReadyRef.current = previewReady;
  }, [previewReady]);
  const [hydratingEditor, setHydratingEditor] = useState(Boolean(initialSid));
  const [sessionLoadFailure, setSessionLoadFailure] = useState<StudioSessionLoadFailure | null>(null);
  const [sessionLoadRetryKey, setSessionLoadRetryKey] = useState(0);
  const sessionLoadGenerationRef = useRef(0);
  const retrySessionLoad = useCallback(() => {
    bootstrapped.current = false;
    setSessionLoadFailure(null);
    setHydratingEditor(true);
    setSessionLoadRetryKey((value) => value + 1);
  }, []);
  // True between `restoring` and `restored` phases — right panel shows a
  // restoring spinner and skips pointing the iframe at port 3000 while
  // the preview server is still restarting inside the sandbox.
  const [isRestoring, setIsRestoring] = useState(false);
  const isRestoringRef = useRef(false);
  useEffect(() => {
    isRestoringRef.current = isRestoring;
  }, [isRestoring]);
  const [isResumingLiveRun, setIsResumingLiveRun] = useState(false);
  const [skillMd, setSkillMd] = useState<string | null>(null);
  const engSkillBufRef = useRef<string>("");
  const [runtimeSid, setRuntimeSid] = useState<string | null>(() => serverSnapshot?.runtimeSessionId ?? null);
  const runtimeSidRef = useRef<string | null>(serverSnapshot?.runtimeSessionId ?? null);
  const [runtimeState, setRuntimeState] = useState<StudioRuntimeState>(() =>
    currentInteraction(history, normalizeRuntimeState(serverSnapshot?.runtimeState), serverSnapshot?.activeTurn ? serverSnapshot.activeTurnId : null)
  );
  const [hasHydratedSession, setHasHydratedSession] = useState(Boolean(serverSnapshot));
  const persistedRuntimeState = useMemo(() => buildPersistedRuntimeState(runtimeState, history, builtAgent), [runtimeState, history, builtAgent]);
  const hasPersistableSession = Boolean(hasHydratedSession || runtimeSid || builtAgent);
  const runtimeStateRef = useRef(runtimeState);
  useEffect(() => {
    runtimeStateRef.current = runtimeState;
  }, [runtimeState]);
  useEffect(() => {
    runtimeSidRef.current = runtimeSid;
  }, [runtimeSid]);
  const iframeUrlRef = useRef("/");
  const previewIframeRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    iframeUrlRef.current = iframeUrl;
  }, [iframeUrl]);
  const previewRevealTimerRef = useRef<number | null>(null);
  const clearPreviewRevealTimer = useCallback(() => {
    if (previewRevealTimerRef.current !== null) {
      window.clearTimeout(previewRevealTimerRef.current);
      previewRevealTimerRef.current = null;
    }
  }, []);
  const preserveLoadedPreviewDuringRestart = useCallback(
    (reason: "publishing" | "reconnecting" = "reconnecting") => {
      // A publish phase changes runtime ownership even when the URL is the
      // same. Responses issued before this boundary cannot unlock Preview.
      if (reason === "publishing") previewStatusSeqRef.current += 1;
      if (!isHttpUrl(iframeUrlRef.current) || displayedPreviewUrlRef.current !== iframeUrlRef.current) return false;
      clearPreviewRevealTimer();
      // Retaining a document must not claim that its backend is available or
      // reset the bounded recovery budget. Only a verified status can do that.
      previewReadyRef.current = false;
      setPreviewReady(false);
      setIsRestoring(true);
      setPreviewPauseReason(reason);
      return true;
    },
    [clearPreviewRevealTimer]
  );
  const schedulePreviewRevealFallback = useCallback(
    (url: string) => {
      clearPreviewRevealTimer();
      previewRevealTimerRef.current = window.setTimeout(() => {
        previewRevealTimerRef.current = null;
        if (iframeUrlRef.current !== url) return;
        finishPreviewRefresh();
      }, 2_500);
    },
    [clearPreviewRevealTimer, finishPreviewRefresh]
  );
  const setPreviewUrlPendingLoad = useCallback(
    (url: string, options?: { forcePending?: boolean }) => {
      const alreadyLoaded = !options?.forcePending && iframeUrlRef.current === url && previewReadyRef.current;
      clearPreviewRevealTimer();
      iframeUrlRef.current = url;
      setIframeUrl(url);
      setPreviewPauseReason(null);
      const dismissBootOverlay = () => {
        setPhase((current) => resolvePhaseAfterVerifiedPreview(current));
      };
      if (alreadyLoaded) {
        clearPreviewRecoveryError();
        sandboxRecoverAttemptsRef.current = 0;
        streamRecoverUntilRef.current = 0;
        previewReadyRef.current = true;
        setPreviewReady(true);
        setIsRestoring(false);
        dismissBootOverlay();
        return;
      }
      // Service status already verified this URL. iframe onLoad and the
      // delayed fallback must not invent a ready Preview on their own.
      previewReadyRef.current = true;
      setPreviewReady(true);
      setIsRestoring(false);
      dismissBootOverlay();
      schedulePreviewRevealFallback(url);
    },
    [clearPreviewRecoveryError, clearPreviewRevealTimer, schedulePreviewRevealFallback]
  );
  const appNameRef = useRef(appName);
  useEffect(() => {
    appNameRef.current = appName;
  }, [appName]);
  const markWorkspaceEstablished = useCallback(() => {
    workspaceEstablishedRef.current = true;
    setWorkspaceTabsReady(true);
  }, []);
  const keepWorkspaceTabsReady = useCallback(() => {
    if (workspaceEstablishedRef.current) {
      setWorkspaceTabsReady(true);
    }
  }, []);
  const hasPreviewUrl = Boolean(iframeUrl && iframeUrl !== "/" && /^https?:\/\//.test(iframeUrl));
  const hasDisplayedPreview = hasPreviewUrl && displayedPreviewUrl === iframeUrl;
  const hasRenderablePreview = hasPreviewUrl && previewReady;
  const previewProjection = resolveStudioPreviewProjection({
    hasPreviewUrl,
    hasDisplayedPreview,
    previewReady,
    isRestoring,
    hydratingEditor,
    isResumingLiveRun,
    previewProblem: lifecycleView.previewProblem,
    loading,
    hasCompletedBuild: Boolean(builtAgent),
    runtimeBooting: isStudioRuntimeBootPhase(phase),
    runtimeFailed: lifecycle.preview.runtime === "failed",
  });
  const awaitingInput = !!runtimeState.pendingQuestion && !isRestoring && !lifecycleView.previewProblem;
  const previewView = awaitingInput && hasDisplayedPreview ? "ready" : previewProjection.view;
  const previewProblem = previewProjection.problem;
  const previewInteractionBlocked = shouldBlockStudioPreviewInteraction({
    hasDisplayedPreview,
    previewReady,
    isRestoring,
    previewPauseReason,
    problem: previewProblem,
  });
  const showPreviewContinuityOverlay = shouldShowStudioPreviewContinuityOverlay({
    hasDisplayedPreview,
    previewInteractionBlocked,
    previewRefreshing,
    previewPauseReason,
    hasPreviewProblem: Boolean(previewProblem),
  });
  useEffect(() => {
    if (previewInteractionBlocked) previewIframeRef.current?.blur();
  }, [previewInteractionBlocked]);
  const lastPreviewBootPhase = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (isStudioRuntimeBootPhase(phase)) lastPreviewBootPhase.current = localizeStudioPhase(phase, UI_LANGUAGE);
  }, [phase]);
  const previewEmptyCopy =
    previewView === "reconnect-failed" || previewView === "building" || previewView === "unavailable" || previewView === "empty"
      ? studioPreviewEmptyCopy(previewView, { hasCompletedBuild: Boolean(builtAgent) })
      : null;
  useEffect(() => {
    if (hasRenderablePreview) clearPreviewRecoveryError();
  }, [clearPreviewRecoveryError, hasRenderablePreview]);
  const ensureBuiltAgentForUrl = useCallback(
    (
      url: string,
      overrides?: {
        id?: string;
        name?: string;
        description?: string;
      }
    ) => {
      if (!isHttpUrl(url)) return;
      setBuiltAgent((prev) => {
        const nextUrl = isE2bPreviewUrl(url) ? stablePublishedUrl(prev?.url) || url : url;
        return prev
          ? {
              ...prev,
              url: nextUrl,
              ...(overrides?.name ? { name: overrides.name } : {}),
              ...(overrides?.description ? { description: overrides.description } : {}),
            }
          : {
              id: (() => {
                const requested = stringValue(overrides?.id);
                if (requested && !isRuntimeSessionId(requested)) return requested;
                const localSid = sidRef.current;
                return localSid && !isRuntimeSessionId(localSid) ? localSid : "local";
              })(),
              slug: "local",
              name: overrides?.name ?? appNameRef.current,
              description: overrides?.description ?? "Generated app",
              url: nextUrl,
            };
      });
    },
    []
  );
  // Last SSE event id seen — used to resume the /stream on page refresh.
  return {
    streamRecoverUntilRef,
    sourceOnlyPreview,
    setSourceOnlyPreview,
    sandboxRecoverAttemptsRef,
    previewStatusSeqRef,
    iframeUrl,
    setIframeUrl,
    previewReady,
    setPreviewReady,
    previewReadyRef,
    setDisplayedPreviewUrl,
    displayedPreviewUrlRef,
    previewPauseReason,
    setPreviewPauseReason,
    hydratingEditor,
    setHydratingEditor,
    sessionLoadFailure,
    setSessionLoadFailure,
    sessionLoadRetryKey,
    sessionLoadGenerationRef,
    retrySessionLoad,
    isRestoring,
    setIsRestoring,
    isRestoringRef,
    setIsResumingLiveRun,
    skillMd,
    setSkillMd,
    engSkillBufRef,
    runtimeSid,
    setRuntimeSid,
    runtimeSidRef,
    awaitingInput,
    pendingQuestion: runtimeState.pendingQuestion,
    setRuntimeState,
    setHasHydratedSession,
    persistedRuntimeState,
    hasPersistableSession,
    runtimeStateRef,
    iframeUrlRef,
    previewIframeRef,
    clearPreviewRevealTimer,
    preserveLoadedPreviewDuringRestart,
    setPreviewUrlPendingLoad,
    appNameRef,
    markWorkspaceEstablished,
    keepWorkspaceTabsReady,
    hasPreviewUrl,
    hasDisplayedPreview,
    previewView,
    previewProblem,
    previewInteractionBlocked,
    showPreviewContinuityOverlay,
    lastPreviewBootPhase,
    previewEmptyCopy,
    ensureBuiltAgentForUrl,
  };
}
