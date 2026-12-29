import { resolveStudioUiLanguage } from "@/lib/studioActivityTimeline";
import { StudioLiveTail } from "../messages/run-activity";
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

export function ConversationPane({ studio }: { studio: StudioController }) {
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
  const language = resolveStudioUiLanguage(input, displayHistory);
  const zh = language === "zh";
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
  function openResultTab() {
    setH5Sheet(null);
    if (isMobileStudioViewport()) setChatOpen(false);
    setActiveTab("preview");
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
      className={`studio-chat-aside ${studio.activeTab !== "preview" ? "max-[641px]:hidden" : ""} flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden bg-[#f8f8f7] max-[641px]:h-full max-[641px]:w-full max-[641px]:max-w-full max-[641px]:flex-1 ${chatOpen ? "is-open w-[var(--oa-side)] translate-x-0 opacity-100 blur-0" : "w-0 -translate-x-3 opacity-0 blur-[3px] max-[641px]:hidden"} max-[641px]:translate-x-0 max-[641px]:opacity-100 max-[641px]:blur-none`}
    >
      <div
        className="studio-chat-aside-inner relative flex min-h-0 min-w-0 flex-1 flex-col [container-type:inline-size] w-[var(--oa-side)] max-[641px]:w-full"
      >
        <div
          ref={conversationScrollRef}
          className="x-msgs-scroll relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-3 pb-5 max-[390px]:px-3"
          onClickCapture={(event) => {
            // Pause before the card grows so the resize observer cannot undo its anchor.
            if (!(event.target instanceof Element) || !event.target.closest('.x-studio-run-summary[aria-expanded="false"], .x-studio-activity-group-toggle[aria-expanded="false"], [data-history-question][aria-expanded="false"]')) return;
            followConversationTailRef.current = false;
            const pane = event.currentTarget;
            requestAnimationFrame(() => {
              if (!pane.isConnected || !pane.clientHeight) return;
              const gap = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
              followConversationTailRef.current = gap <= 2;
              setAwayFromTail(gap > 2);
            });
          }}
          onScroll={(event) => {
            const scroller = event.currentTarget;
            if (!scroller.clientHeight) return;
            const nextScrollTop = scroller.scrollTop;
            setAwayFromTail(scroller.scrollHeight - scroller.clientHeight - nextScrollTop > 2);
            // A reader can scroll between a layout write and the next animation frame.
            // Ignore only the position we actually wrote, never a subsequent upward move.
            if (programmaticConversationScrollRef.current && Math.abs(nextScrollTop - previousConversationScrollTopRef.current) <= 1) {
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
                onOpenResult={builtAgent ? openResultTab : undefined}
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
                onSubmitAnswers={studio.pendingQuestion ? onSubmitAnswers : undefined}
                onOpenCode={studio.openCode}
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

        {loading && !showConversationSkeleton && (
          <StudioLiveTail
            responseLanguage={resolveStudioUiLanguage(postInFlight ? input : "", displayHistory)}
            message={displayHistory.at(-1)}
            startedAt={activeTurnStartedAt ?? undefined}
            phase={phase}
            stopping={turnCancellationPending}
            submitting={postInFlight && Boolean(input.trim())}
            deciding={pendingDecisions.length > 0}
          />
        )}
        <div
          ref={composerNode}
          className="h5-composer relative w-full px-3 pt-1.5 pb-[max(9px,env(safe-area-inset-bottom),var(--keyboard-offset,0px))]"
        >
          {builtAgent && !composerBusy && !input && !showConversationSkeleton && (
            <StudioSuggestions language={language} project={builtAgent.name || appName} onInsert={insertDraft} />
          )}
          <Composer language={language}
            editorRef={editor}
            onTrigger={togglePicker}
            bottomLeftSlot={
              <>
                <StudioAttachments language={language} query={mentionFilter} onMention={(agent) => editor.current?.mention(agent)} onInsert={insertDraft} disabled={composerBusy} />
                {awayFromTail && (
                  <button
                    className="oa-jump ml-1 inline-flex size-[30px] items-center justify-center rounded-lg text-[#60605d] hover:bg-[#efefed]"
                    type="button"
                    title={zh ? "跳到最新消息" : "Jump to latest"}
                    aria-label={zh ? "跳到最新消息" : "Jump to latest"}
                    onClick={jumpToLatest}
                  >
                    <StudioIcon name="latest" />
                  </button>
                )}
              </>
            }
            value={input}
            onChange={setInput}
            onSubmit={() => {
              void send();
            }}
            placeholder={isRestoring && !composerBusy ? (zh ? "正在恢复源码。现在可以发送，恢复后会执行。" : "Source is restoring. You can send now; it will run after restore.") : composerHint(displayHistory, language)}
            disabled={composerBusy}
            stopLabel={studio.awaitingInput || pendingDecisions.length ? (zh ? "停止等待" : "Stop waiting") : (zh ? "停止生成" : "Stop generating")}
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
