import { MentionAgentContext, type MentionHandle } from "@/components/shared/MentionInput";
import { useRef, useState } from "react";
import { StudioAttachments, StudioSuggestions, composerHint } from "../studio/StudioConversationTools";
import { StudioIcon } from "../studio/StudioHeader";
import { Composer } from "@/components/ui";
import { DecisionRouter } from "@atoms-demo/decision-ui";
import { ChatResult } from "../ChatResult";
import { StudioConversationSkeleton } from "../studio/StudioConversationSkeleton";
import { nextStudioConversationFollowState } from "@/lib/studioConversationScroll";
import { type StudioController } from "./use-studio-controller";
import { isMobileStudioViewport } from "./studio-runtime";

import type { AppVersion } from "@/lib/version-timeline";
import type { VersionControls } from "../studio/version-controls";
export function ConversationPane({ studio, versions }: { studio: StudioController; versions: VersionControls }) {
  const {
    input,
    setInput,
    loading,
    retryableProblem,
    error,
    activeTurnStartedAt,
    phase,
    chatOpen,
    setChatOpen,
    setActiveTab,
    setH5Sheet,
    isRestoring,
    pendingDecisions,
    turnCancellationPending,
    setCodeSelected,
    setFileSheetOpen,
    postInFlight,
    composerBusy,
    conversationScrollRef,
    conversationContentRef,
    followConversationTailRef,
    previousConversationScrollTopRef,
    programmaticConversationScrollRef,
    displayHistory,
    showConversationSkeleton,
    send,
    editUserMessage,
    retry,
    onSubmitAnswers,
    planLoading,
    onSubmitDecision,
    stopBuildTurn,
    builtAgent,
    appName,
  } = studio;
  const composerNode = useRef<HTMLDivElement>(null);
  const editor = useRef<MentionHandle>(null);
  const insertDraft = (text: string) => editor.current?.insert(text);
  const [mentionFilter, setMentionFilter] = useState("");
  const togglePicker = (query: string | null) => {
    setMentionFilter(query ?? "");
    const menu = composerNode.current?.querySelector<HTMLDetailsElement>(".oa-tools details");
    if (menu) menu.open = query !== null;
  };
  const [awayFromTail, setAwayFromTail] = useState(false);
  function openResultTab(tab: "preview" | "versions", version?: AppVersion) {
    setH5Sheet(null);
    setFileSheetOpen(false);
    if (tab === "versions") versions.setHistory(true);
    else versions.select(version);
  }

  function jumpToLatest() {
    const el = conversationScrollRef.current;
    if (!el) return;
    followConversationTailRef.current = true;
    el.scrollTop = el.scrollHeight;
    setAwayFromTail(false);
  }

  return (
    <aside
      aria-hidden={!chatOpen}
      {...(!chatOpen ? { inert: true } : {})}
      className={`studio-chat-aside flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden bg-[#f8f8f7] max-[640px]:h-full max-[640px]:w-full max-[640px]:max-w-full max-[640px]:flex-1 ${chatOpen ? "is-open w-[var(--studio-chat-width,500px)] translate-x-0 opacity-100 blur-0 max-[1024px]:min-[641px]:w-[clamp(300px,38vw,360px)]" : "w-0 -translate-x-3 opacity-0 blur-[3px] max-[640px]:hidden"} max-[640px]:translate-x-0 max-[640px]:opacity-100 max-[640px]:blur-none`}
    >
      <div
        className="studio-chat-aside-inner relative flex min-h-0 min-w-0 flex-1 flex-col [container-type:inline-size] w-[var(--studio-chat-width,500px)] max-[1024px]:min-[641px]:w-[clamp(300px,38vw,360px)] max-[640px]:w-full"
      >
        <div
          ref={conversationScrollRef}
          className="x-msgs-scroll relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-2.5 pt-4 pr-[19px] pb-[29px] pl-2.5 max-[390px]:px-3"
          onScroll={(event) => {
            const scroller = event.currentTarget;
            const nextScrollTop = scroller.scrollTop;
            setAwayFromTail(scroller.scrollHeight - scroller.clientHeight - nextScrollTop > 80);
            if (programmaticConversationScrollRef.current) {
              previousConversationScrollTopRef.current = nextScrollTop;
              return;
            }
            followConversationTailRef.current = nextStudioConversationFollowState({
              previousScrollTop: previousConversationScrollTopRef.current,
              nextScrollTop,
              scrollHeight: scroller.scrollHeight,
              clientHeight: scroller.clientHeight,
              wasFollowing: followConversationTailRef.current,
            });
            previousConversationScrollTopRef.current = nextScrollTop;
          }}
        >
          <StudioConversationSkeleton visible={showConversationSkeleton} />

          <div
            ref={conversationContentRef}
            className={`studio-conversation-content [overflow-anchor:none] transition-opacity duration-[180ms] delay-[40ms] ${showConversationSkeleton ? "opacity-0" : "is-ready opacity-100"}`}
            aria-hidden={showConversationSkeleton}
          >
            <MentionAgentContext.Provider value={composerBusy ? null : (agent) => editor.current?.mention(agent)}>
              <ChatResult
                history={displayHistory}
                versions={showConversationSkeleton ? undefined : versions}
                onOpenResult={builtAgent || versions.versions.length ? openResultTab : undefined}
                planLoading={planLoading}
                loading={loading}
                error={error}
                phase={phase}
                onRetry={
                  retryableProblem?.action === "reload"
                    ? () => window.location.reload()
                    : retryableProblem?.action === "retry-turn" && !loading
                      ? retry
                      : undefined
                }
                onEditUserMessage={editUserMessage}
                onSubmitAnswers={(agentKey, answers) => void onSubmitAnswers(agentKey, answers)}
                onOpenFile={(path) => {
                  if (versions.viewing) {
                    versions.setArchivePath(path);
                    setFileSheetOpen(false);
                    setH5Sheet(null);
                    setActiveTab("code");
                    return;
                  }
                  setCodeSelected(path);
                  if (isMobileStudioViewport()) {
                    setFileSheetOpen(false);
                    setChatOpen(false);
                    setActiveTab("preview");
                    setH5Sheet("code");
                  } else {
                    setFileSheetOpen(true);
                  }
                }}
                showStreamingCursor
                activeTurnStartedAt={activeTurnStartedAt ?? undefined}
                pendingUserContent={postInFlight ? input : undefined}
              />
            </MentionAgentContext.Provider>
            {pendingDecisions.length > 0 && (
              <div className="x-decision-stack mt-4 grid gap-2.5">
                {pendingDecisions.map((d) => (
                  <DecisionRouter key={d.id} decision={d} onSubmit={onSubmitDecision} />
                ))}
              </div>
            )}
            <div className="studio-conversation-tail h-px [overflow-anchor:auto]" aria-hidden="true" />
          </div>
        </div>

        <div
          ref={composerNode}
          className="h5-composer relative w-full px-[9px] pt-1.5 pb-[max(9px,env(safe-area-inset-bottom),var(--keyboard-offset,0px))]"
        >
          {awayFromTail && (
            <button
              className="oa-jump absolute bottom-[calc(100%+10px)] left-1/2 z-10 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-[#e1e1de] bg-white shadow-[0_1px_3px_#0001]"
              type="button"
              aria-label="Jump to latest"
              onClick={jumpToLatest}
            >
              <StudioIcon name="latest"/>
            </button>
          )}
          {builtAgent && !composerBusy && !input && !showConversationSkeleton && (
            <StudioSuggestions project={builtAgent.name || appName} onInsert={insertDraft} />
          )}
          {versions.viewing && (
            <p className="oa-v-hint">Viewing {versions.viewing.label.toUpperCase()}. Edits apply to the latest version. Restore first to edit this one.</p>
          )}
          <Composer
            editorRef={editor}
            onTrigger={togglePicker}
            bottomLeftSlot={
              <StudioAttachments query={mentionFilter} onMention={(agent) => editor.current?.mention(agent)} onInsert={insertDraft} disabled={composerBusy} />
            }
            value={input}
            onChange={setInput}
            onSubmit={() => {
              void send();
            }}
            placeholder={isRestoring && !composerBusy ? "Source is restoring. You can send now; it will run after restore." : composerHint(displayHistory)}
            disabled={composerBusy}
            generating={composerBusy && !turnCancellationPending}
            onStop={() => {
              void stopBuildTurn();
            }}
          />
        </div>
      </div>
    </aside>
  );
}
