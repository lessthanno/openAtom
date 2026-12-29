"use client";
import type { CodeTarget } from "@/components/chat/workspace/code-target";
import { useState } from "react";
import { MessageActions } from "@/components/ui";
import { resolveStudioUiLanguage, type StudioUiLanguage } from "@/lib/studioActivityTimeline";
import {
  groupStudioConversationTurns,
  studioAssistantHasVisibleStream,
  studioAssistantIsEmptyCancelled,
  studioTurnHasLaterUserPrompt,
  studioTurnHasVisibleStream,
} from "@/lib/studioConversationTurns";
import { projectStudioTerminalProblem } from "@/lib/studioTurnProjection";
import type { ChatMessage, OptionCard } from "@/lib/types";
import { toRenderableText } from "./messages/message-content";
import { isConversationProblemVisible, InlineErrorAlert, safeTopLevelStudioError } from "./messages/message-problem";
import { UserMessageEditor } from "./messages/user-message-editor";
import { UserMessageBubble } from "./messages/user-message";
import { AssistantMsg } from "./messages/assistant-message";

export function ChatResult({
  history,
  onOpenResult,
  loading,
  error,
  phase,
  onSelectOption,
  onApprovePlan,
  onRevisePlan,
  planLoading,
  onSubmitAnswers,
  onRetry,
  onOpenCode,
  plannerPlanJson,
  minimal,
  showStreamingCursor = true,
  onEditUserMessage,
  activeTurnStartedAt,
  pendingUserContent,
}: {
  history: ChatMessage[];
  onOpenResult?: () => void;
  loading: boolean;
  error: unknown;
  /** Current CLI/orchestrator phase text (e.g. "Starting Claude CLI…", "Waiting for model response…").
      Surfaced inside the persona bubble while its content is still empty. */
  phase?: string;
  onSelectOption?: (option: OptionCard) => void;
  onApprovePlan?: () => void;
  onRevisePlan?: (feedback: string) => void;
  planLoading?: boolean;
  /** Called when the user submits answers so the paused orchestrator can resume. */
  onSubmitAnswers?: (agentKey: string, answers: Record<string, string>, requestId?: string) => void;
  /** When set, the error block renders a "Retry" button that re-sends the last
      user message. Caller owns what "retry" means (rebuild / re-ask / etc). */
  onRetry?: () => void;
  onOpenCode?: (target: CodeTarget) => void;
  plannerPlanJson?: string | null;
  /** Replaces a user turn, drops superseded messages, and immediately starts
      a new Studio turn. Omit in surfaces that do not support branching. */
  onEditUserMessage?: (messageIndex: number, content: string) => void;
  /** Agent-build mode: collapse every persona ("Musk/PM", "sunshuo/QA", "Engineer")
      into a single generic assistant voice. Also hides tool-call chips and
      mission captions. Set this to `true` for productType="agent" flows so
      the UI matches the gallery's single-voice chat design. */
  minimal?: boolean;
  showStreamingCursor?: boolean;
  activeTurnStartedAt?: number;
  /** User text whose build request is still being accepted. Render it as a
      provisional turn so an older assistant run is never relabeled as the
      new live SSE run while POST /api/app/build is in flight. */
  pendingUserContent?: string;
}) {
  const [editingUserIndex, setEditingUserIndex] = useState<number | null>(null);
  const [editedUserContent, setEditedUserContent] = useState("");
  const latestMessage = history.at(-1);
  const pendingSubmission = Boolean(loading && pendingUserContent?.trim());
  const latestMessageProblem = latestMessage?.role === "assistant" ? latestMessage.problem : undefined;
  const showTopLevelError = Boolean(toRenderableText(error)) && !isConversationProblemVisible(latestMessageProblem);
  const pendingLanguage = resolveStudioUiLanguage(pendingUserContent, history);
  const conversationTurns = groupStudioConversationTurns(history);
  // Neutral follow-ups (for example "2") can inherit only an earlier request.
  // A later switch of language must not relabel the preceding conversation.
  const priorRequests: ChatMessage[] = [];
  let lastDate = "";

  const bubbleLayout = "flex min-w-0 max-w-[86%] flex-col items-end @max-[390px]:max-w-[92%]";
  const renderUserRow = (msg: ChatMessage, i: number, language: StudioUiLanguage) => {
    const content = toRenderableText(msg.content);
    return (
      <div
        className="group x-user-row flex items-start justify-end"
      >
        <div className={editingUserIndex === i ? "w-full min-w-0" : bubbleLayout}>
          {editingUserIndex === i ? (
            <UserMessageEditor
              language={language}
              originalContent={content}
              value={editedUserContent}
              onChange={setEditedUserContent}
              onCancel={() => {
                setEditingUserIndex(null);
                setEditedUserContent("");
              }}
              onSubmit={() => {
                onEditUserMessage?.(i, editedUserContent);
                setEditingUserIndex(null);
                setEditedUserContent("");
              }}
            />
          ) : (
            <>
              <UserMessageBubble content={content} language={language} />
              <div className="x-msg-actions mt-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 max-[641px]:hidden">
                <MessageActions
                  language={language}
                  onCopy={() => {
                    void navigator.clipboard.writeText(content);
                  }}
                  onEdit={
                    onEditUserMessage && !loading
                      ? () => {
                          setEditingUserIndex(i);
                          setEditedUserContent(content);
                        }
                      : undefined
                  }
                />
              </div>
            </>
          )}
        </div>
      </div>
    );
  };

  const renderAssistant = (msg: ChatMessage, i: number, isLast: boolean, responseLanguage: StudioUiLanguage) => {
    const content = toRenderableText(msg.content);
    const persistedProblem = msg.turnStatus === "failed" && !msg.problem ? projectStudioTerminalProblem("", undefined, responseLanguage) : msg.problem;
    const problem = isLast && !studioTurnHasLaterUserPrompt(history, i) && isConversationProblemVisible(persistedProblem)
      ? persistedProblem : undefined;
    const canRetryFailed = msg.turnStatus === "failed" && !loading && Boolean(problem);
    if (problem?.kind === "studio-error" && msg.turnStatus !== "failed") {
      return <InlineErrorAlert key={i} language={responseLanguage} title={problem.title} message={problem.message} onRetry={loading ? undefined : onRetry} />;
    }

    return (
      <AssistantMsg
        key={i}
        content={content}
        onOpenResult={isLast && !msg.problem && msg.turnStatus === "completed" ? onOpenResult : undefined}
        contentFinalized={msg.contentFinalized}
        turnStatus={msg.turnStatus}
        turnId={msg.turnId}
        liveTurn={Boolean(loading && !pendingSubmission && !msg.turnStatus && !latestMessage?.turnStatus &&
          (isLast || (msg.turnId && msg.turnId === latestMessage?.turnId)))}
        options={msg.options}
        plan={msg.plan}
        planDraft={msg.planDraft}
        skippedQuestions={msg.skippedQuestions}
        problem={problem}
        showProblem={Boolean(problem)}
        files={msg.files}
        agent={minimal ? undefined : msg.agent}
        toolCalls={minimal ? undefined : msg.toolCalls}
        activityEvents={minimal ? undefined : msg.activityEvents}
        thinking={minimal ? undefined : msg.thinking}
        thinkingDone={msg.thinkingDone}
        thinkingDurationMs={msg.thinkingDurationMs}
        minimal={minimal}
        questions={msg.questions}
        answers={msg.answers}
        isLast={isLast}
        loading={loading && !pendingSubmission}
        phase={phase}
        onRetry={canRetryFailed || (!loading && msg.turnStatus !== "failed" && Boolean(problem) && isLast) ? onRetry : undefined}
        onSelectOption={onSelectOption}
        onApprovePlan={onApprovePlan}
        onRevisePlan={onRevisePlan}
        planLoading={planLoading}
        onSubmitAnswers={onSubmitAnswers}
        onOpenCode={onOpenCode}
        plannerPlanJson={plannerPlanJson}
        showStreamingCursor={showStreamingCursor}
        responseLanguage={responseLanguage}
        turnStartedAt={msg.turnStartedAt ?? (isLast ? activeTurnStartedAt : undefined)}
      />
    );
  };

  return (
    <div className="flex flex-col gap-4">
      {conversationTurns.map((turn, turnIndex) => {
        const language = resolveStudioUiLanguage(turn.user?.content, priorRequests);
        if (turn.user) priorRequests.push(turn.user);
        const start = turn.assistants.find(({ message }) => message.turnStartedAt)?.message.turnStartedAt;
        const date = start && Number.isFinite(start) ? new Date(start) : null;
        const showDate = date && date.toDateString() !== lastDate;
        if (date) lastDate = date.toDateString();
        const isLastTurn = turnIndex === conversationTurns.length - 1;
        const livePlaceholder = Boolean(loading && !pendingSubmission && isLastTurn && latestMessage?.role === "user");
        return (
          <div
            key={turn.userIndex ?? `lead-${turn.assistants[0]?.index ?? turnIndex}`}
            lang={language}
            className={`x-studio-turn flex flex-col gap-3.5 [&+&]:mt-[26px]${studioTurnHasVisibleStream(turn) || livePlaceholder ? " has-sse" : ""}`}
          >
            {showDate && <div className="oa-day flex items-center justify-center gap-2 text-xs text-[#9a9a97] before:h-px before:flex-1 before:bg-[#eeedeb] after:h-px after:flex-1 after:bg-[#eeedeb]">
              {date.toLocaleDateString(language === "zh" ? "zh-CN" : "en-US", { year: "numeric", month: "short", day: "numeric" })}
            </div>}
            {turn.user && turn.userIndex != null ? renderUserRow(turn.user, turn.userIndex, language) : null}
            {turn.assistants.map(({ message, index }, assistantIndex) => {
              const isLiveAssistant = isLastTurn && !pendingSubmission && !livePlaceholder && assistantIndex === turn.assistants.length - 1;
              const emptyCancelled = studioAssistantIsEmptyCancelled(message);
              const visible = studioAssistantHasVisibleStream(message) || (emptyCancelled ? !!message.content?.trim() : isLiveAssistant && loading);
              return visible ? renderAssistant(message, index, isLiveAssistant, language) : null;
            })}
            {livePlaceholder ? (
              <AssistantMsg
                content=""
                isLast
                loading
                phase={phase}
                minimal={minimal}
                showStreamingCursor={showStreamingCursor}
                onRetry={undefined}
                onSelectOption={onSelectOption}
                onApprovePlan={onApprovePlan}
                onRevisePlan={onRevisePlan}
                planLoading={planLoading}
                onSubmitAnswers={onSubmitAnswers}
                onOpenCode={onOpenCode}
                plannerPlanJson={plannerPlanJson}
                responseLanguage={language}
                turnStartedAt={activeTurnStartedAt}
              />
            ) : null}
          </div>
        );
      })}
      {pendingSubmission && (
        <div lang={pendingLanguage} className="x-studio-turn has-sse flex flex-col gap-3.5">
          <div className="group x-user-row flex items-start justify-end">
            <div className={bubbleLayout}>
              <UserMessageBubble content={pendingUserContent?.trim() ?? ""} language={pendingLanguage} />
            </div>
          </div>
          <AssistantMsg
            content=""
            isLast
            loading
            phase={phase}
            minimal={minimal}
            showStreamingCursor={showStreamingCursor}
            onRetry={undefined}
            onSelectOption={onSelectOption}
            onApprovePlan={onApprovePlan}
            onRevisePlan={onRevisePlan}
            planLoading={planLoading}
            onSubmitAnswers={onSubmitAnswers}
            onOpenCode={onOpenCode}
            plannerPlanJson={plannerPlanJson}
            responseLanguage={pendingLanguage}
            turnStartedAt={activeTurnStartedAt}
          />
        </div>
      )}
      {showTopLevelError && <InlineErrorAlert language={pendingLanguage} message={safeTopLevelStudioError(error, pendingLanguage)} onRetry={!loading ? onRetry : undefined} />}
    </div>
  );
}

export { InlineErrorAlert } from "./messages/message-problem";
export { compactStudioFailureReason } from "./messages/message-problem";
export { StudioRunActivity } from "./messages/run-activity";
export { UserMessageEditor } from "./messages/user-message-editor";
