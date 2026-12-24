import { StudioPreviewLoadingState } from "../studio/StudioPreviewLoadingState";
import { StudioPreviewInterruption } from "../studio/StudioPreviewInterruption";
import { localizeLegacyStudioChromeCopy, localizeLegacyStudioProblemCopy } from "@/lib/studioLegacyChromeCopy";
import { isStudioRuntimeBootPhase, studioPreviewLoadingCopy } from "@/lib/studioLivePhase";
import { type StudioController } from "./use-studio-controller";
import { UI_LANGUAGE, isHttpUrl } from "./studio-runtime";

function RefreshIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none">
      <path d="M2 7a5 5 0 1 0 1-3M2 4V7h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CodeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
      <path d="M5 3.5 2 7l3 3.5M9 3.5 12 7l-3 3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function PreviewTools({ studio }: { studio: StudioController }) {
  const {
    sidRef,
    setH5Sheet,
    workspaceTabsReady,
    setPreviewVersion,
    previewRefreshing,
    setPreviewRefreshing,
    previewDevice,
    setPreviewDevice,
    previewRefreshTimerRef,
    clearPreviewRefreshTimer,
    iframeUrl,
    runtimeSidRef,
    iframeUrlRef,
    previewIframeRef,
    previewInteractionBlocked,
    checkPreviewRuntime,
    hasPreviewUrl,
  } = studio;
  return (
    <div className="oa-preview-actions flex items-center gap-1">
      {/* Refresh */}
      <button
        type="button"
        className={`x-studio-preview-refresh inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-[rgba(28,25,23,0.12)] bg-[var(--bg-page)] text-[#44403c] hover:border-[rgba(28,25,23,0.2)] hover:bg-[rgba(28,25,23,0.06)] hover:text-[var(--text-primary)] ${previewRefreshing ? "is-busy cursor-progress border-[rgba(28,25,23,0.22)] bg-[rgba(28,25,23,0.04)] text-[var(--text-primary)] [&_svg]:animate-[x-studio-run-spin_700ms_linear_infinite]" : ""}`}
        disabled={previewInteractionBlocked}
        aria-label={previewRefreshing ? "Refreshing preview" : "Refresh preview"}
        aria-busy={previewRefreshing}
        title={previewRefreshing ? "Refreshing preview…" : "Refresh preview"}
        onClick={() => {
          if (previewRefreshing) return;
          setPreviewRefreshing(true);
          clearPreviewRefreshTimer();
          const url = iframeUrlRef.current;
          const frame = previewIframeRef.current;
          if (frame && /^https?:\/\//.test(url)) {
            try {
              frame.contentWindow?.location.reload();
            } catch {
              setPreviewVersion((v) => v + 1);
            }
          }
          if (runtimeSidRef.current || sidRef.current) {
            void checkPreviewRuntime("manual");
          }
          previewRefreshTimerRef.current = window.setTimeout(() => {
            previewRefreshTimerRef.current = null;
            setPreviewRefreshing(false);
          }, 1_200);
        }}
      >
        <RefreshIcon />
      </button>
      <div className="x-studio-preview-devices inline-flex shrink-0 items-center gap-1 max-[640px]:hidden" role="group" aria-label="Preview size">
        <button
          type="button"
          className={`x-studio-preview-refresh inline-flex size-9 shrink-0 items-center justify-center rounded-full border ${previewDevice === "desktop" ? "is-active border-[color-mix(in_srgb,var(--brand)_32%,transparent)] bg-[color-mix(in_srgb,var(--brand)_8%,transparent)] text-[var(--brand)]" : "border-[rgba(28,25,23,0.12)] bg-[var(--bg-page)] text-[#44403c]"}`}
          aria-pressed={previewDevice === "desktop"}
          aria-label="Desktop preview"
          title="Desktop preview"
          onClick={() => setPreviewDevice("desktop")}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
            <rect x="3" y="4" width="18" height="13" rx="2" />
            <path d="M8 20h8M12 17v3" strokeLinecap="round" />
          </svg>
        </button>
        <button
          type="button"
          className={`x-studio-preview-refresh inline-flex size-9 shrink-0 items-center justify-center rounded-full border ${previewDevice === "mobile" ? "is-active border-[color-mix(in_srgb,var(--brand)_32%,transparent)] bg-[color-mix(in_srgb,var(--brand)_8%,transparent)] text-[var(--brand)]" : "border-[rgba(28,25,23,0.12)] bg-[var(--bg-page)] text-[#44403c]"}`}
          aria-pressed={previewDevice === "mobile"}
          aria-label="Mobile preview"
          title="Mobile preview"
          onClick={() => setPreviewDevice("mobile")}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
            <rect x="7" y="3" width="10" height="18" rx="2" />
            <path d="M11 18h2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <button
        type="button"
        className="x-studio-preview-refresh h5-phone-only hidden size-9 shrink-0 items-center justify-center rounded-full border border-[rgba(28,25,23,0.12)] bg-[var(--bg-page)] text-[#44403c] max-[640px]:inline-flex"
        aria-label="Code"
        title="Code"
        disabled={!workspaceTabsReady}
        aria-disabled={!workspaceTabsReady}
        onClick={() => {
          if (!workspaceTabsReady) return;
          setH5Sheet("code");
        }}
      >
        <CodeIcon />
      </button>

      {hasPreviewUrl && (
            <a
              href={iframeUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open preview in a new tab"
              title="Open preview in a new tab"
              className="x-studio-preview-open inline-flex size-8 items-center justify-center rounded-lg text-[#a8a29e] hover:text-[var(--text-primary)]"
            >
              <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden>
                <path d="M4 2h6v6M2 10L10 2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
            </a>
      )}
    </div>
  );
}

export function PreviewPane({ studio }: { studio: StudioController }) {
  const {
    sid,
    restoreSidRef,
    reopenInFlightRef,
    loadingRef,
    activeTurnIdRef,
    builtAgent,
    phase,
    previewRuntimePhase,
    activeTab,
    previewVersion,
    previewDevice,
    finishPreviewRefresh,
    appName,
    iframeUrl,
    setPreviewReady,
    previewReadyRef,
    setDisplayedPreviewUrl,
    displayedPreviewUrlRef,
    previewPauseReason,
    isRestoring,
    setIsRestoring,
    iframeUrlRef,
    previewIframeRef,
    clearPreviewRevealTimer,
    hasDisplayedPreview,
    previewView,
    previewProblem,
    previewInteractionBlocked,
    showPreviewContinuityOverlay,
    lastPreviewBootPhase,
    previewEmptyCopy,
    previewFiles,
    postInFlight,
    reopenSandbox,
    retryPreviewRecovery,
  } = studio;
  const previewHasError = previewView === "reconnect-failed" || previewView === "unavailable";
  const previewProcessActive = showPreviewContinuityOverlay || ["building", "loading", "restoring", "reconnecting"].includes(previewView);
  const processPhase = previewHasError ? (lastPreviewBootPhase.current ?? "") : phase;
  const previewProcessStage =
    showPreviewContinuityOverlay || previewView === "loading" || /^(?:Starting Next\.js|Starting preview|Loading preview|正在启动预览|正在加载预览)/i.test(processPhase)
      ? ("preview" as const)
      : isStudioRuntimeBootPhase(processPhase) || previewView === "restoring" || previewView === "reconnecting"
        ? ("environment" as const)
        : previewView === "building" || previewFiles.length > 0
          ? ("files" as const)
          : undefined;
  const previewProcessProps = {
    stage: previewProcessStage,
    active: previewProcessActive,
    title: previewHasError
      ? localizeLegacyStudioChromeCopy(previewProblem?.title) || previewEmptyCopy?.title || "Preview unavailable"
      : !previewProcessActive
        ? (previewEmptyCopy?.title ?? "The app will appear here")
        : studioPreviewLoadingCopy(phase, UI_LANGUAGE, previewProcessStage ?? "environment", previewRuntimePhase).title,
    detail: previewHasError
      ? localizeLegacyStudioChromeCopy(previewProblem?.message) || previewEmptyCopy?.detail || "Could not reach the preview environment."
      : previewProcessActive
        ? studioPreviewLoadingCopy(phase, UI_LANGUAGE, previewProcessStage ?? "environment", previewRuntimePhase).detail
        : (previewEmptyCopy?.title ?? "The app will appear here"),
    error: previewHasError ? { code: previewProblem?.code, diagnosticId: previewProblem?.diagnosticId, stage: lastPreviewBootPhase.current } : undefined,
    onRetry: previewHasError && (previewProblem?.action === "retry-preview" || !previewProblem) ? () => retryPreviewRecovery() : undefined,
  };
  return (
    <>
      {/* Content — only mount iframe when we have a specific /route.
              Base URL (`/`) just shows the scaffold fallback page, which is visual
              noise; keep the loading halo visible until harness emits route-generated. */}
      {activeTab === "preview" && (
        <>
          {hasDisplayedPreview && previewProblem ? (
            <StudioPreviewInterruption
              publishing={previewPauseReason === "publishing"}
              problem={localizeLegacyStudioProblemCopy(previewProblem)}
              lastStep={lastPreviewBootPhase.current}
              onRetry={retryPreviewRecovery}
            />
          ) : null}
          {previewView === "ready" || previewView === "loading" ? (
            <div
              className={`x-studio-preview-stage relative flex min-h-0 flex-1 ${previewDevice === "mobile" ? "justify-center bg-[#ecece8] px-3 py-4 [&_iframe]:h-full [&_iframe]:w-[390px] [&_iframe]:max-w-full [&_iframe]:flex-[0_0_390px] [&_iframe]:rounded-3xl [&_iframe]:shadow-[0_12px_32px_rgb(30_37_62_/_10%)]" : ""}`}
              data-device={previewDevice}
            >
              <iframe
                ref={previewIframeRef}
                key={`preview-${previewVersion}`}
                src={iframeUrl}
                inert={previewInteractionBlocked}
                aria-hidden={previewInteractionBlocked || undefined}
                tabIndex={previewInteractionBlocked ? -1 : undefined}
                className="h-full w-full flex-1 border-0 bg-[var(--bg-surface)]"
                title={builtAgent?.name ?? appName}
                onLoad={() => {
                  // onLoad is only presentation evidence after service has
                  // verified this URL; it cannot promote a cached scaffold.
                  if (previewReadyRef.current && iframeUrlRef.current === iframeUrl && isHttpUrl(iframeUrl)) {
                    displayedPreviewUrlRef.current = iframeUrl;
                    setDisplayedPreviewUrl(iframeUrl);
                  }
                  clearPreviewRevealTimer();
                  finishPreviewRefresh();
                }}
                onError={() => {
                  const restoreRef = sid || builtAgent?.id;
                  if (
                    /\.e2b\.app\b/.test(iframeUrl) &&
                    !isRestoring &&
                    !postInFlight &&
                    !loadingRef.current &&
                    !activeTurnIdRef.current &&
                    reopenInFlightRef.current === null &&
                    restoreRef
                  ) {
                    setIsRestoring(true);
                    setPreviewReady(false);
                    restoreSidRef.current = restoreRef;
                    void reopenSandbox();
                  }
                }}
              />
              {previewView === "loading" || showPreviewContinuityOverlay ? <StudioPreviewLoadingState {...previewProcessProps} overlay /> : null}
            </div>
          ) : (
            <StudioPreviewLoadingState {...previewProcessProps} />
          )}
        </>
      )}
    </>
  );
}
