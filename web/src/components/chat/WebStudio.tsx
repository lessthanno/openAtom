"use client";
import "./studio.css";
import { useState } from "react";
import { StudioNavigation } from "./studio/StudioNavigation";
import { studioAppTitleFromPrompt } from "@/lib/studioAppTitle";
import { AppBar, BackButton, WorkspaceIdentity } from "@/components/ui";
import { PublishMenu } from "./PublishMenu";
import { STUDIO_CHAT_DEFAULT_WIDTH, STUDIO_CHAT_MIN_WIDTH } from "@/lib/studioPaneResize";
import { PRODUCT_NAME } from "@/lib/agentIdentity";
import { BrandMark } from "@/components/shared/BrandMark";
import { type WebStudioProps } from "./workspace/session-data";
import { useStudioController } from "./workspace/use-studio-controller";
import { StudioSessionLoadErrorPage } from "./workspace/session-load-error";
import { isBusyPublishState } from "./workspace/publish-state";
import { ConversationPane } from "./workspace/conversation-pane";
import { StudioHeader } from "./studio/StudioHeader";
import { prefersFittedPreview } from "./workspace/mobile-preview";
import { PreviewPane, PreviewTools } from "./workspace/preview-pane";
import { CodeWorkspace } from "./workspace/code-workspace";

const MOBILE_VIEWS = [
  { id: "edit", label: "Chat" },
  { id: "preview", label: "Preview" },
] as const;

export { StudioPreviewLoadingState } from "./studio/StudioPreviewLoadingState";
export { StudioConversationSkeleton } from "./studio/StudioConversationSkeleton";
export { buildDistinctFileLabels } from "./studio/GroupedFileTree";

export function WebStudio(props: WebStudioProps) {
  const studio = useStudioController(props);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sizing, setSizing] = useState<{ id: string; fit: boolean }>();
  const {
    handleStudioBack,
    studioRootRef,
    studioBodyRef,
    chatWidth,
    chatMaxWidth,
    sid,
    loading,
    builtAgent,
    phase,
    chatOpen,
    setChatOpen,
    applyChatWidth,
    finishChatResize,
    handleChatResizePointerDown,
    handleChatResizePointerMove,
    handleChatResizeKeyDown,
    activeTab,
    setActiveTab,
    h5Sheet,
    setH5Sheet,
    workspaceTabsReady,
    publishState,
    unpublishing,
    sessionLoadFailure,
    retrySessionLoad,
    isRestoring,
    runtimeSid,
    logLines,
    publishAgent,
    cancelDeploy,
    unpublishAgent,
  } = studio;
  /* ─── Render ─── */
  if (sessionLoadFailure) {
    return (
      <div className="studio-workspace flex h-[var(--app-h)] flex-col overflow-hidden bg-[var(--bg-surface)]">
        <AppBar
          left={
            <div className="flex min-w-0 items-center gap-2.5">
              <BackButton onClick={handleStudioBack} label="Back" />
              <WorkspaceIdentity logo={<BrandMark size={24} />} title={PRODUCT_NAME} subtitle="Studio" />
            </div>
          }
        />
        <StudioSessionLoadErrorPage status={sessionLoadFailure.status} kind={sessionLoadFailure.kind} onRetry={retrySessionLoad} onBack={handleStudioBack} />
      </div>
    );
  }

  const showingPreview = activeTab === "preview" && !h5Sheet && studio.previewView === "ready";
  const project = sid ?? "";
  const fit = sizing?.id === project ? sizing.fit :
    prefersFittedPreview(studio.displayHistory?.find(message => message.role === "user")?.content ?? "");
  const mobileView = activeTab === "code" ? "none" : chatOpen ? "edit" : "preview";

  return (
    <div
      ref={studioRootRef}
      data-navigation-open={navigationOpen}
      data-phone-preview={showingPreview && !chatOpen}
      className="studio-workspace oa-studio flex h-[var(--app-h)] flex-col overflow-hidden bg-[#f8f8f7] text-[#20201f] [--oa-side:var(--studio-chat-width,500px)] max-[1024px]:min-[641px]:[--oa-side:clamp(300px,40vw,380px)]"
    >
      <StudioNavigation open={navigationOpen} currentId={sid} onClose={() => setNavigationOpen(false)} />
      <StudioHeader
        navigationOpen={navigationOpen}
        onOpenNavigation={() => setNavigationOpen(true)}
        name={studioAppTitleFromPrompt(builtAgent?.name || studio.appName || "")}
        tab={activeTab}
        onSelect={(next) => {
          setH5Sheet(null);
          setActiveTab(next);
        }}
        codeReady={workspaceTabsReady}
        chatOpen={chatOpen}
        toggleChat={() => setChatOpen((open) => !open)}
        onBack={handleStudioBack}
        publish={
          <PublishMenu
            blockedReason={
              loading
                ? "Generation is in progress. Publish after it finishes."
                : !builtAgent
                  ? "Publish after the first generation finishes."
                  : isRestoring
                    ? "Restoring the runtime. Please wait."
                    : !runtimeSid
                      ? "Reconnect Preview before publishing."
                      : null
            }
            state={publishState}
            onPublish={() => void publishAgent()}
            onCancel={() => void cancelDeploy()}
            onUnpublish={() => void unpublishAgent()}
            unpublishing={unpublishing}
            progressText={isBusyPublishState(publishState) ? phase || undefined : undefined}
            progressLines={logLines.filter((line) => line.startsWith("[deploy]")).map((line) => line.replace(/^\[deploy\]\s?/, ""))}
          />
        }
        phonePreviewBar={showingPreview && (
          <nav className="studio-preview-bar" aria-label="Studio views">
            <button type="button" onClick={() => setChatOpen(true)}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="m10 3-5 5 5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Chat
            </button>
            <button
              type="button"
              aria-label="Fit preview"
              aria-pressed={fit}
              title={fit ? "Use full width" : "Fit preview"}
              onClick={() => setSizing({ id: project, fit: !fit })}
            >
              Fit
            </button>
          </nav>
        )}
        tools={<PreviewTools studio={studio} />}
      />

      {/* ═══ BODY — preview keeps the two-pane workspace from first paint;
          Code takes over the right panel. */}
      <div
        ref={studioBodyRef}
        className={`studio-workspace-body studio-workspace-stage relative flex min-h-0 flex-1 overflow-hidden${chatOpen ? " is-chat-view" : ""}`}
      >
        <ConversationPane studio={studio} />
        {chatOpen && (
          <button
            type="button"
            className="studio-pane-separator absolute inset-y-0 z-[2] hidden w-2 min-w-2 -translate-x-1/2 cursor-col-resize touch-none border-0 bg-transparent p-0 min-[1025px]:block before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-[var(--border-color)] hover:before:w-0.5 hover:before:bg-[var(--brand)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] focus-visible:outline-offset-[-2px] focus-visible:before:w-0.5 focus-visible:before:bg-[var(--brand)]"
            style={{ left: "var(--studio-chat-width, 500px)" }}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize conversation pane"
            aria-valuemin={STUDIO_CHAT_MIN_WIDTH}
            aria-valuemax={chatMaxWidth}
            aria-valuenow={chatWidth}
            onPointerDown={handleChatResizePointerDown}
            onPointerMove={handleChatResizePointerMove}
            onPointerUp={(event) => finishChatResize(event.currentTarget, event.pointerId)}
            onPointerCancel={(event) => finishChatResize(event.currentTarget, event.pointerId)}
            onKeyDown={handleChatResizeKeyDown}
            onDoubleClick={() => applyChatWidth(STUDIO_CHAT_DEFAULT_WIDTH, true)}
          />
        )}
        {/* ─── RIGHT: Preview / Code panel ─── */}
        {/* Keep preview visible from first paint, like the agent workspace's
            ready-state split view. */}
        <main className={`studio-workspace-main relative mr-[9px] mb-[9px] flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-white shadow-[0_0_0_1px_#1717160d] max-[641px]:mx-[5px] max-[641px]:mb-1 ${activeTab === "preview" && chatOpen ? "max-[641px]:hidden" : ""}`}>
          <div className={activeTab === "preview" ? "flex min-h-0 flex-1 flex-col" : "hidden"}><PreviewPane studio={studio} fit={showingPreview && fit} /></div>

          {/* Code tab — file tree (left) + source viewer (right) */}
          {(activeTab === "code" || h5Sheet === "code") && <CodeWorkspace studio={studio} />}
        </main>
      </div>
      <nav
        className="studio-mobile-tabbar z-[31] hidden min-h-[calc(56px+env(safe-area-inset-bottom,0px))] items-center justify-center border-t border-[color-mix(in_srgb,var(--color-ink)_6%,transparent)] bg-[color-mix(in_srgb,var(--bg-surface)_82%,transparent)] px-4 pt-[5px] pb-[calc(5px+env(safe-area-inset-bottom,0px))] backdrop-blur-[20px] max-[641px]:flex"
        aria-label="Studio views"
        data-active={mobileView}
      >
        <div className="studio-mobile-tabbar-track relative grid w-[min(100%,420px)] grid-cols-2 rounded-full bg-[var(--bg-subtle)] p-[3px]">
          <span
            className={`studio-mobile-tabbar-thumb pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] w-[calc((100%-6px)/2)] rounded-full bg-[var(--bg-surface)] shadow-[var(--shadow-sm)] transition-[transform,opacity] duration-200 ${mobileView === "none" ? "opacity-0" : "opacity-100"} ${mobileView === "preview" ? "translate-x-full" : "translate-x-0"}`}
            aria-hidden
          />
          {MOBILE_VIEWS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`relative z-[1] flex min-h-10 min-w-0 items-center justify-center rounded-full px-3 text-[13px] font-medium ${mobileView === id ? "is-active font-semibold text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}
              aria-current={mobileView === id ? "page" : undefined}
              onClick={() => {
                setH5Sheet(null);
                setActiveTab("preview");
                setChatOpen(id === "edit");
              }}
            >
              <span className="studio-mobile-tabbar-label">{label}</span>
            </button>
          ))}
        </div>
      </nav>
      <style>{`@keyframes xa-thinking-pulse { 0%,100% { opacity: 1; } 50% { opacity: .35; } }`}</style>
    </div>
  );
}

export { resolveInvalidPreviewRuntimeAction } from "./workspace/studio-runtime";
export { studioOverlapCancelRefs } from "./workspace/studio-runtime";
export { resolvePreviewSnapshotUnavailableMessage } from "./workspace/studio-runtime";
export { decodeStudioFilePayload } from "./workspace/studio-errors";
export { StudioSessionLoadErrorPage } from "./workspace/session-load-error";
export type { StudioPreviewView } from "./workspace/preview-view";
export { resolveStudioPreviewView } from "./workspace/preview-view";
export { resolveStudioPreviewProjection } from "./workspace/preview-view";
export { shouldShowStudioPreviewContinuityOverlay } from "./workspace/preview-view";
export { shouldHidePreviewAfterTerminalFailure } from "./workspace/preview-view";
export { studioPreviewEmptyCopy } from "./workspace/preview-view";
export { shouldShowStudioPreviewEmptyIdentity } from "./workspace/preview-view";
