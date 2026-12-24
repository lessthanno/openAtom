"use client";
import { VersionCard, type VersionControls } from "./studio/version-controls";
import { placeVersions, type AppVersion } from "@/lib/version-timeline";
import { useState } from "react";
import { MessageActions } from "@/components/ui";
import { resolveStudioUiLanguage } from "@/lib/studioActivityTimeline";
import {
  groupStudioConversationTurns,
  studioAssistantHasVisibleStream,
  studioAssistantIsEmptyCancelled,
  studioTurnHasLaterUserPrompt,
  studioTurnHasVisibleStream,
} from "@/lib/studioConversationTurns";
import { localizeLegacyStudioProblemCopy } from "@/lib/studioLegacyChromeCopy";
import { projectStudioTerminalProblem } from "@/lib/studioTurnProjection";
import type { ChatMessage, OptionCard } from "@/lib/types";
import { toRenderableText } from "./messages/message-content";
import { isConversationProblemVisible, InlineErrorAlert, safeTopLevelStudioError } from "./messages/message-problem";
import { UserMessageEditor } from "./messages/user-message-editor";
import { UserMessageBubble } from "./messages/user-message";
import { AssistantMsg } from "./messages/assistant-message";

export function ChatResult({
  history,
  versions,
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
  onOpenFile,
  plannerPlanJson,
  minimal,
  showStreamingCursor = true,
  onEditUserMessage,
  activeTurnStartedAt,
  pendingUserContent,
}: {
  history: ChatMessage[];
  versions?: VersionControls;
  onOpenResult?: (tab: "preview" | "versions", version?: AppVersion) => void;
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
  onSubmitAnswers?: (agentKey: string, answers: Record<string, string>) => void;
  /** When set, the error block renders a "Retry" button that re-sends the last
      user message. Caller owns what "retry" means (rebuild / re-ask / etc). */
  onRetry?: () => void;
  /** When set alongside an error, renders a "Top Up" link button. */
  /** Called when the user clicks a file chip inside an assistant bubble —
      the host (WebStudio) switches to the Code tab and selects that file. */
  onOpenFile?: (path: string) => void;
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
  const topLevelErrorLanguage = resolveStudioUiLanguage([...history].reverse().find((message) => message.role === "user")?.content ?? "");
  let latestFailedTurnIndex = -1;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index]?.role === "assistant" && history[index]?.turnStatus === "failed") {
      latestFailedTurnIndex = index;
      break;
    }
  }
  const conversationTurns = groupStudioConversationTurns(history);
  const timeline = placeVersions(versions?.versions ?? [], conversationTurns);
  let lastDate = "";

  const renderUserRow = (msg: ChatMessage, i: number) => {
    const content = toRenderableText(msg.content);
    return (
      <div
        className="group x-user-row flex items-start justify-end"
      >
        <div
          style={{
            width: editingUserIndex === i ? "100%" : "auto",
            maxWidth: editingUserIndex === i ? "100%" : "76%",
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            minWidth: 0,
          }}
        >
          {editingUserIndex === i ? (
            <UserMessageEditor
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
              <UserMessageBubble content={content} />
              <div className="x-msg-actions mt-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 max-[640px]:hidden">
                <MessageActions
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

  const renderAssistant = (msg: ChatMessage, i: number, isLast: boolean, version?: AppVersion) => {
    const content = toRenderableText(msg.content);
    const responseLanguage = resolveStudioUiLanguage(
      [...history]
        .slice(0, i)
        .reverse()
        .find((message) => message.role === "user")?.content ?? ""
    );
    const persistedProblem = msg.turnStatus === "failed" && !msg.problem ? projectStudioTerminalProblem("", undefined, responseLanguage) : msg.problem;
    const localizedProblem = persistedProblem?.kind === "studio-error" ? localizeLegacyStudioProblemCopy(persistedProblem) : persistedProblem;
    const problem = msg.turnStatus === "failed" ? localizedProblem : isConversationProblemVisible(localizedProblem) ? localizedProblem : undefined;
    const hasLaterUserPrompt = studioTurnHasLaterUserPrompt(history, i);
    const canRetryFailed =
      msg.turnStatus === "failed" &&
      !loading &&
      i === latestFailedTurnIndex &&
      problem?.state !== "superseded" &&
      problem?.state !== "resolved" &&
      !hasLaterUserPrompt;
    if (problem?.kind === "studio-error" && msg.turnStatus !== "failed") {
      return <InlineErrorAlert key={i} title={problem.title} message={problem.message} onRetry={loading ? undefined : onRetry} />;
    }

    return (
      <AssistantMsg
        key={i}
        content={content}
        versionCard={version && versions && <VersionCard controls={versions} version={version} />}
        onOpenResult={
          onOpenResult && (version || (isLast && !msg.problem && msg.turnStatus === "completed"))
            ? (tab) => onOpenResult(tab, version)
            : undefined
        }
        contentFinalized={msg.contentFinalized}
        turnStatus={msg.turnStatus}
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
        retrying={Boolean(loading && i === latestFailedTurnIndex && !hasLaterUserPrompt && !pendingSubmission && problem?.state !== "resolved")}
        retried={msg.turnStatus === "failed" && problem?.state === "superseded" && !hasLaterUserPrompt}
        onSelectOption={onSelectOption}
        onApprovePlan={onApprovePlan}
        onRevisePlan={onRevisePlan}
        planLoading={planLoading}
        onSubmitAnswers={onSubmitAnswers}
        onOpenFile={onOpenFile}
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
        const version = timeline.placed.get(turnIndex);
        const lastReply = turn.assistants.at(-1)?.message;
        const inlineVersion = lastReply && !lastReply.problem && lastReply.turnStatus === "completed" && studioAssistantHasVisibleStream(lastReply)
          ? version
          : undefined;
        const start = turn.assistants.find(({ message }) => message.turnStartedAt)?.message.turnStartedAt;
        const date = start && Number.isFinite(start) ? new Date(start).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "";
        const showDate = date && date !== lastDate;
        if (date) lastDate = date;
        const isLastTurn = turnIndex === conversationTurns.length - 1;
        const livePlaceholder = Boolean(loading && !pendingSubmission && isLastTurn && latestMessage?.role === "user");
        return (
          <div
            key={turn.userIndex ?? `lead-${turn.assistants[0]?.index ?? turnIndex}`}
            className={`x-studio-turn flex flex-col gap-3.5 [&+&]:mt-[26px]${studioTurnHasVisibleStream(turn) || livePlaceholder ? " has-sse" : ""}`}
          >
            {showDate && <div className="oa-day flex items-center justify-center gap-2 text-xs text-[#9a9a97] before:h-px before:flex-1 before:bg-[#eeedeb] after:h-px after:flex-1 after:bg-[#eeedeb]">{date}</div>}
            {turn.user && turn.userIndex != null ? renderUserRow(turn.user, turn.userIndex) : null}
            {turn.assistants.map(({ message, index }, assistantIndex) => {
              const isLiveAssistant = isLastTurn && !pendingSubmission && !livePlaceholder && assistantIndex === turn.assistants.length - 1;
              const emptyCancelled = studioAssistantIsEmptyCancelled(message);
              if (emptyCancelled && !(typeof message.content === "string" && message.content.trim())) return null;
              if (!studioAssistantHasVisibleStream(message) && !emptyCancelled && !(isLiveAssistant && loading)) return null;
              return renderAssistant(message, index, isLiveAssistant, assistantIndex === turn.assistants.length - 1 ? inlineVersion : undefined);
            })}
            {versions && version && !inlineVersion && <VersionCard controls={versions} version={version} />}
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
                onOpenFile={onOpenFile}
                plannerPlanJson={plannerPlanJson}
                responseLanguage={resolveStudioUiLanguage(toRenderableText(latestMessage?.content))}
                turnStartedAt={activeTurnStartedAt}
              />
            ) : null}
          </div>
        );
      })}
      {versions && timeline.rest.map((v) => <VersionCard key={v.id} version={v} controls={versions} />)}
      {pendingSubmission && (
        <div className="x-studio-turn has-sse flex flex-col gap-3.5">
          <div className="group x-user-row flex items-start justify-end">
            <div style={{ width: "auto", maxWidth: "76%", display: "flex", flexDirection: "column", alignItems: "flex-end", minWidth: 0 }}>
              <UserMessageBubble content={pendingUserContent?.trim() ?? ""} />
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
            onOpenFile={onOpenFile}
            plannerPlanJson={plannerPlanJson}
            responseLanguage={resolveStudioUiLanguage(pendingUserContent ?? "")}
            turnStartedAt={activeTurnStartedAt}
          />
        </div>
      )}
      {showTopLevelError && <InlineErrorAlert message={safeTopLevelStudioError(error, topLevelErrorLanguage)} onRetry={!loading ? onRetry : undefined} />}
    </div>
  );
}

export { InlineErrorAlert } from "./messages/message-problem";
export { compactStudioFailureReason } from "./messages/message-problem";
export { StudioRunActivity } from "./messages/run-activity";
export { UserMessageEditor } from "./messages/user-message-editor";
