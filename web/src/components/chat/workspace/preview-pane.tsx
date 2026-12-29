import { stableUrlFromPublishState } from "@/components/chat/workspace/publish-state";
import { usePortraitCanvas } from "./mobile-preview";
import { usePreviewBackup } from "./use-preview-backup";
import { StudioPreviewLoadingState } from "../studio/StudioPreviewLoadingState";
import { StudioPreviewInterruption } from "../studio/StudioPreviewInterruption";
import { localizeLegacyStudioChromeCopy, localizeLegacyStudioProblemCopy } from "@/lib/studioLegacyChromeCopy";
import { isStudioRuntimeBootPhase, studioPreviewLoadingCopy } from "@/lib/studioLivePhase";
import { firstPreviewFailure } from "./preview-view";
import { type StudioController } from "./use-studio-controller";
import { resolveStudioUiLanguage } from "@/lib/studioActivityTimeline";
import { isHttpUrl } from "./studio-runtime";

function RefreshIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 14 14" fill="none">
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
    runtimeSidRef,
    iframeUrlRef,
    previewIframeRef,
    previewInteractionBlocked,
    checkPreviewRuntime,
  } = studio;
  const publishedUrl = stableUrlFromPublishState(studio.publishState);
  const flyUrl = /^https:\/\/[a-z0-9-]+\.fly\.dev(?:[/?#]|$)/i.test(publishedUrl) ? publishedUrl : "";
  const nextDevice = previewDevice === "desktop" ? "mobile" : "desktop";
  const label = `Switch to ${nextDevice} preview`;
  const tool = "x-studio-preview-refresh inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-[#595956] hover:bg-[#e9e9e6] disabled:opacity-45";
  return (
    <div className="oa-preview-actions flex items-center gap-0.5 min-[741px]:grow">
      {/* Refresh */}
      <button
        type="button"
        className={`${tool} ${previewRefreshing ? "is-busy cursor-progress [&_svg]:animate-[x-studio-run-spin_700ms_linear_infinite]" : ""}`}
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
      <button
        type="button"
        className={`${tool} max-[641px]:hidden`}
        aria-label={label}
        title={label}
        onClick={() => setPreviewDevice(nextDevice)}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
          {nextDevice === "mobile" ? (
            <>
              <rect x="7" y="3" width="10" height="18" rx="2" />
              <path d="M11 18h2" />
            </>
          ) : (
            <>
              <rect x="3" y="4" width="18" height="13" rx="2" />
              <path d="M8 20h8M12 17v3" />
            </>
          )}
        </svg>
      </button>
      <button
        type="button"
        className="x-studio-preview-refresh h5-phone-only hidden size-9 shrink-0 items-center justify-center rounded-full border border-[rgba(28,25,23,0.12)] bg-[var(--bg-page)] text-[#44403c] max-[641px]:inline-flex"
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

      {flyUrl && (
            <a
              href={flyUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open published app on Fly.io in a new tab"
              title="Open published app on Fly.io in a new tab"
              className="x-studio-preview-open inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-[#595956] hover:bg-[#e9e9e6] min-[741px]:ml-auto"
            >
              <svg width="14" height="14" viewBox="0 0 12 12" fill="none" aria-hidden>
                <path d="M4 2h6v6M2 10L10 2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
            </a>
      )}
    </div>
  );
}

export function PreviewPane({ studio, fit = false }: { studio: StudioController; fit?: boolean }) {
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
  const backupFailed = usePreviewBackup(studio);
  const language = resolveStudioUiLanguage("", studio.displayHistory);
  const zh = language === "zh";
  const stage = usePortraitCanvas(fit, previewView === "ready" && activeTab === "preview", previewDevice === "mobile");
  const failure = firstPreviewFailure(previewView, studio.conversationProblem);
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
      ? localizeLegacyStudioChromeCopy(previewProblem?.title, language) || previewEmptyCopy?.title || "Preview unavailable"
      : !previewProcessActive
        ? (previewEmptyCopy?.title ?? "The app will appear here")
        : studioPreviewLoadingCopy(phase, language, previewProcessStage ?? "environment", previewRuntimePhase).title,
    detail: previewHasError
      ? localizeLegacyStudioChromeCopy(previewProblem?.message, language) || previewEmptyCopy?.detail || "Could not reach the preview environment."
      : previewProcessActive
        ? studioPreviewLoadingCopy(phase, language, previewProcessStage ?? "environment", previewRuntimePhase).detail
        : (previewEmptyCopy?.title ?? "The app will appear here"),
    error: previewHasError ? { code: previewProblem?.code, diagnosticId: previewProblem?.diagnosticId, stage: lastPreviewBootPhase.current } : undefined,
    onRetry: previewHasError && (previewProblem?.action === "retry-preview" || !previewProblem) ? () => retryPreviewRecovery() : undefined,
  };
  // A verified URL must mount before its first onLoad, including after a
  // refresh during approval. Only sessions without a URL need this prompt.
  if (activeTab === "preview" && studio.awaitingInput && !studio.hasPreviewUrl) {
    const plan = studio.pendingQuestion?.questions?.some((q) => q.id === "__plan__");
    const title = plan ? "Review the plan to start building" : "Answer the questions to continue";
    return <StudioPreviewLoadingState language={language} active={false} title={title} detail={title} />;
  }
  if (activeTab === "preview" && !studio.hasPreviewUrl && !studio.loading && failure) {
    return <StudioPreviewLoadingState language={language} active={false} {...failure} />;
  }
  return (
    <>
      {/* Content — only mount iframe when we have a specific /route.
              Base URL (`/`) just shows the scaffold fallback page, which is visual
              noise; keep the loading halo visible until harness emits route-generated. */}
      {activeTab === "preview" && (
        <>
          {backupFailed && (
            <div role="alert" className="shrink-0 bg-amber-50 px-4 py-2 text-sm text-amber-950">
              {zh ? "更改已保存在当前预览中。备份失败，换到新预览时可能无法恢复。" : "Changes saved in this preview. Backup failed, so they may not transfer to a new preview."}
            </div>
          )}
          {studio.sourceOnlyPreview && (
            <div role="alert" className="flex shrink-0 items-center justify-between gap-2 bg-amber-50 px-4 py-2 text-sm text-amber-950">
              {zh ? "源码已在新预览中恢复，不包含上一次预览的记录。" : "Source restored in a new preview. Records from the previous preview aren’t included."}
              <button type="button" aria-label={zh ? "关闭预览提示" : "Dismiss preview notice"} onClick={() => studio.setSourceOnlyPreview(false)}>×</button>
            </div>
          )}
          {studio.slowRestore && isRestoring && !studio.loading && !postInFlight && previewPauseReason !== "publishing" && (
            <div role="status" className="absolute inset-x-3 bottom-4 z-[3] mx-auto flex max-w-fit flex-wrap items-center justify-center gap-2 rounded-xl border border-black/10 bg-white px-3 py-2 text-sm text-stone-700 shadow-sm">
              {zh ? "预览启动时间比平时长。" : "Preview is taking longer than usual."}
              <button type="button" className="rounded-lg bg-stone-900 px-3 py-2 text-white" onClick={() => studio.stopPreviewWait()}>
                {zh ? "停止等待" : "Stop waiting"}
              </button>
            </div>
          )}
          {hasDisplayedPreview && (previewProblem || previewInteractionBlocked) ? (
            <StudioPreviewInterruption
              language={language}
              publishing={previewPauseReason === "publishing"}
              problem={previewProblem ? localizeLegacyStudioProblemCopy(previewProblem, language) : undefined}
              lastStep={lastPreviewBootPhase.current}
              onRetry={retryPreviewRecovery}
            />
          ) : null}
          {previewView === "ready" || previewView === "loading" ? (
            <div
              className={`x-studio-preview-stage relative flex min-h-0 flex-1 ${previewDevice === "mobile" ? "justify-center bg-[#ecece8] px-3 py-4 [&_iframe]:h-full [&_iframe]:w-[390px] [&_iframe]:max-w-full [&_iframe]:flex-[0_0_390px] [&_iframe]:rounded-3xl [&_iframe]:shadow-[0_12px_32px_rgb(30_37_62_/_10%)]" : ""}`}
              ref={stage}
              data-device={previewDevice}
            >
              <iframe
                ref={previewIframeRef}
                key={`preview-${previewVersion}-${sid}-${studio.runtimeSid}-${iframeUrl}`}
                name={sid && studio.runtimeSid ? "oa-preview-" + sid : undefined}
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
              {previewView === "loading" || showPreviewContinuityOverlay ? <StudioPreviewLoadingState language={language} {...previewProcessProps} overlay /> : null}
            </div>
          ) : (
            <StudioPreviewLoadingState language={language} {...previewProcessProps} />
          )}
        </>
      )}
    </>
  );
}
