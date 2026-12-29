import type { CodeTarget } from "@/components/chat/workspace/code-target";
import { isAppChange, visibleCompletionSummary } from "@/lib/activity/narration";
import { AgentMentionButton } from "@/components/shared/MentionInput";
import { useRef, useEffect, useMemo } from "react";
import { QuestionCard, StreamingCursor } from "@/components/ui";
import { MarkdownRenderer } from "@/components/shared/MarkdownRenderer";
import {
  buildStudioCompletionFallback,
  formatStudioProseForDisplay,
  studioAssistantContentForDisplay,
  type StudioUiLanguage,
} from "@/lib/studioActivityTimeline";
import { AgentPortrait } from "@/components/shared/AgentPortrait";
import { canonicalizeProductIdentity, isProductIdentity, PRODUCT_NAME, studioRoleLabel } from "@/lib/agentIdentity";
import { localizeLegacyStudioChromeCopy } from "@/lib/studioLegacyChromeCopy";
import { isStudioCancelledStopCopy, STUDIO_CANCELLED_STOP_COPY_EN, studioCancelledStopCopyForDisplay } from "@/lib/studioConversationTurns";
import { OptionCards } from "../OptionCards";
import { PlanCard } from "../PlanCard";
import { PlanDraftCard } from "../PlanDraftCard";
import { PlannerPlanCard, parsePlannerPlanFile } from "../PlannerPlanCard";
import type { ChatMessage, OptionCard, PlanData } from "@/lib/types";
import { extractFileOutputs, hasMeaningfulStudioActivity, messageFilePath } from "./message-content";
import { extractStructuredFilePreview, extractPlannerPlanFromContent } from "./plan-content";
import { safeFailedTerminalContent, TerminalProblemSummary, InlineErrorAlert } from "./message-problem";
import { StudioRunActivity } from "./run-activity";
import { EditedFilesSummary } from "./edited-files-summary";

// Only link a direct reference to the Preview tab in completed prose.
// Code spans and fenced blocks are handled separately by MarkdownRenderer.
function linkPreview(text: string, open: () => void) {
  const tokens = text.split(/((?<=可在|点击|打开|前往|切换到|查看)预览(?=中|里|页|面板|标签|查看|[，。！])|(?<=\b[Oo]pen |\b[Ii]n |\b[Cc]lick )Preview\b)/gu);
  if (tokens.length === 1) return text;
  return tokens.map((token, index) => index % 2 === 0 ? token : (
    <button type="button" className="oa-inline-preview mx-[5px] my-px inline-flex h-6 min-w-[58px] items-center justify-center gap-[5px] rounded-[14px] bg-[#ebeef7] px-2 align-middle text-xs font-semibold text-[#425bff] hover:bg-[#dce2fa]" key={index} onClick={open}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="4" width="20" height="16" rx="3" />
        <path d="M2 10h20M5 7h1m2 0h1" />
      </svg>
      {token}
    </button>
  ));
}

export function AssistantMsg({
  content,
  onOpenResult,
  contentFinalized,
  turnStatus,
  turnId,
  liveTurn,
  options,
  plan,
  planDraft,
  skippedQuestions,
  problem,
  showProblem,
  files,
  agent,
  toolCalls,
  activityEvents,
  thinking,
  thinkingDurationMs,
  questions,
  answers,
  isLast,
  loading,
  phase,
  onRetry,
  onSelectOption,
  onApprovePlan,
  onRevisePlan,
  planLoading,
  onSubmitAnswers,
  onOpenCode,
  plannerPlanJson,
  minimal,
  showStreamingCursor,
  responseLanguage: language = "en",
  turnStartedAt,
}: {
  content: string;
  onOpenResult?: () => void;
  contentFinalized?: boolean;
  turnStatus?: ChatMessage["turnStatus"];
  turnId?: string;
  liveTurn?: boolean;
  options?: OptionCard[];
  plan?: PlanData;
  planDraft?: ChatMessage["planDraft"];
  skippedQuestions?: boolean;
  problem?: ChatMessage["problem"];
  showProblem?: boolean;
  files?: ChatMessage["files"];
  agent?: ChatMessage["agent"];
  toolCalls?: ChatMessage["toolCalls"];
  activityEvents?: ChatMessage["activityEvents"];
  thinking?: string;
  thinkingDone?: boolean;
  thinkingDurationMs?: number;
  questions?: ChatMessage["questions"];
  answers?: ChatMessage["answers"];
  isLast: boolean;
  loading: boolean;
  phase?: string;
  onRetry?: () => void;
  onSelectOption?: (option: OptionCard) => void;
  onApprovePlan?: () => void;
  onRevisePlan?: (feedback: string) => void;
  planLoading?: boolean;
  onSubmitAnswers?: (agentKey: string, answers: Record<string, string>, requestId?: string) => void;
  onOpenCode?: (target: CodeTarget) => void;
  plannerPlanJson?: string | null;
  minimal?: boolean;
  showStreamingCursor?: boolean;
  responseLanguage?: StudioUiLanguage;
  turnStartedAt?: number;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const zh = language === "zh";
  const publicContent = useMemo(() => {
    const displayed = visibleCompletionSummary(studioAssistantContentForDisplay(content, activityEvents, contentFinalized));
    return isStudioCancelledStopCopy(displayed) ? studioCancelledStopCopyForDisplay(displayed, language) : localizeLegacyStudioChromeCopy(displayed, language);
  }, [activityEvents, content, contentFinalized, language]);
  const extractedFileOutputs = useMemo(() => extractFileOutputs(publicContent), [publicContent]);
  const fileOutputs = useMemo(() => (files !== undefined ? files : extractedFileOutputs), [files, extractedFileOutputs]);
  const structuredFilePreview = useMemo(() => extractStructuredFilePreview(publicContent, fileOutputs), [fileOutputs, publicContent]);
  const appFiles = useMemo(
    () => fileOutputs.filter(({ path }) => isAppChange(path)),
    [fileOutputs]
  );
  const inlinePlannerPlan = useMemo(() => extractPlannerPlanFromContent(publicContent), [publicContent]);
  const activeProblem = showProblem === false ? undefined : problem;
  // Planner plans get a dedicated roster card — hide the raw JSON from the
  // markdown renderer so we don't double-render it as a snippet.json file card.
  const visibleContent = structuredFilePreview || inlinePlannerPlan ? "" : publicContent;
  const terminalContent = activeProblem?.kind === "studio-error" && turnStatus === "failed" ? safeFailedTerminalContent(visibleContent, activeProblem) : "";
  const displayAgent = agent ? canonicalizeProductIdentity(agent) : null;
  const hasRunActivity = hasMeaningfulStudioActivity({ activityEvents, thinking, toolCalls });
  const plannerPlanSource =
    fileOutputs.length === 1 && /plan\.json$/i.test(fileOutputs[0]?.path ?? "") && typeof plannerPlanJson === "string" ? plannerPlanJson : "";
  const filePlannerPlan =
    !inlinePlannerPlan && fileOutputs.length === 1
      ? (parsePlannerPlanFile(structuredFilePreview ?? content ?? plannerPlanSource, fileOutputs[0]?.path ?? "") ??
        parsePlannerPlanFile(plannerPlanSource, fileOutputs[0]?.path ?? ""))
      : null;

  const activeRun = isLast && loading && !turnStatus;
  const openCode = onOpenCode && ((target: CodeTarget) => {
    const change = target.mode === "diff" ? files?.find(file => messageFilePath(file.path) === target.path) : undefined;
    onOpenCode({
      ...target,
      turnId,
      live: liveTurn ?? activeRun,
      ...(change && {
        additions: target.additions ?? change.additions,
        deletions: target.deletions ?? change.deletions,
      }),
    });
  });
  const publicQuestions = questions?.filter((question) => question.id !== "__plan__");
  const waitingForReview = Boolean(isLast && !turnStatus && (
    (planDraft?.status === "awaiting_approval" && !planLoading) ||
    (publicQuestions?.length && !answers && !planDraft && !skippedQuestions)
  ));
  const fallbackSummary =
    !visibleContent && !activeRun && !activeProblem && !inlinePlannerPlan && turnStatus !== "failed"
      ? turnStatus === "cancelled"
        ? studioCancelledStopCopyForDisplay(STUDIO_CANCELLED_STOP_COPY_EN, language)
        : appFiles.length > 0
          ? turnStatus === "completed"
            ? buildStudioCompletionFallback(appFiles, language)
            : zh ? "文件已更新，但还未确认构建完成。请先查看预览。" : "Files changed, but completion has not been confirmed. Check Preview before continuing."
          : turnStatus === "completed"
            ? localizeLegacyStudioChromeCopy("This run finished, but no final reply arrived. Ask again.", language)
            : ""
      : "";
  const editedFiles = !minimal && !activeRun && appFiles.length > 0 && (!filePlannerPlan || turnStatus === "failed") ? (
    <EditedFilesSummary files={appFiles} onOpenCode={openCode} language={language} />
  ) : null;
  const resultContent = visibleContent || fallbackSummary;
  const showMarkdownSummary = Boolean(turnStatus !== "failed" && resultContent && !activeProblem && !inlinePlannerPlan && (!activeRun || !activityEvents?.length));
  const hasMessage = Boolean(resultContent || publicQuestions?.length || planDraft || plan || options?.length || inlinePlannerPlan || activeProblem);
  const showAssistantIdentity = displayAgent
    ? !isProductIdentity(displayAgent) || hasMessage || hasRunActivity
    : hasMessage && !activeRun && !hasRunActivity && appFiles.length === 0 && !turnStatus;
  const questionAgent =
    displayAgent ??
    (questions && questions.length > 0
      ? {
          key: "planner",
          name: PRODUCT_NAME,
          role: "Planner",
          initial: "o",
          color: "#1C1917",
        }
      : null);
  const role = displayAgent && !isProductIdentity(displayAgent) ? studioRoleLabel(displayAgent.role, language) : "";
  // Follow the stream — auto-scroll the bubble's inner container to the
  // bottom ONLY if the user is already parked at the bottom. If they've
  // scrolled up to re-read an earlier line, we don't yank them back down.
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const distance = el.scrollHeight - (el.scrollTop + el.clientHeight);
    if (distance < 80) el.scrollTop = el.scrollHeight;
  }, [visibleContent]);

  return (
    <div className="group x-assistant-row pl-[clamp(4px,44cqw-167px,44px)] break-words text-[#474745] @max-[390px]:pl-1" data-turn-status={turnStatus}>
      <div className="min-w-0">
        {showAssistantIdentity && (
          <div
            className="oa-identity mb-2 ml-[calc(-1*clamp(4px,44cqw-167px,44px))] flex min-h-8 flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)] @max-[390px]:ml-0 @max-[390px]:gap-[5px] [&_.agent-portrait]:size-8 [&_.agent-portrait]:rounded-full [&_.agent-portrait]:bg-[#edece8] [&_.agent-portrait]:object-contain [&_.agent-portrait]:p-[3px] [&_time]:text-[13px] [&_time]:whitespace-nowrap @max-[390px]:[&_time]:text-xs"
          >
            {displayAgent ? (
              <>
                <AgentMentionButton agentKey={displayAgent.key} name={displayAgent.name} language={language} />
                <span className="font-semibold text-[var(--text-primary)]">{displayAgent.name}</span>
                {role && (
                  <span className="studio-agent-role inline-flex items-center gap-2 text-[13px]">
                    <span className="text-[var(--border-strong,#dadad8)]" aria-hidden="true">|</span>
                    {role}
                  </span>
                )}
              </>
            ) : (
              <>
                <AgentPortrait size={28} />
                <span>{PRODUCT_NAME}</span>
              </>
            )}
            {turnStartedAt && Number.isFinite(turnStartedAt) ? (
              <time title={zh ? "本轮开始时间" : "Turn started"} className="ml-auto text-[var(--text-tertiary)]">
                {new Date(turnStartedAt).toLocaleString(zh ? "zh-CN" : "en-US", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
              </time>
            ) : null}
          </div>
        )}
        <StudioRunActivity
          loading={loading && !waitingForReview}
          phase={phase}
          thinking={thinking}
          thinkingDurationMs={thinkingDurationMs}
          toolCalls={toolCalls}
          activityEvents={activityEvents}
          isLast={isLast}
          onOpenCode={openCode}
          responseLanguage={language}
          turnStartedAt={turnStartedAt}
          turnStatus={turnStatus}
        >
          {showMarkdownSummary ? (
            <div
              ref={contentRef}
              className={`x-sse-response x-studio-run-result cursor-text text-base leading-[1.75] text-[var(--text-primary)] select-text${activeRun ? " is-streaming" : ""}`}
            >
              <MarkdownRenderer
                content={formatStudioProseForDisplay(resultContent)}
                suppressHorizontalRules
                renderText={onOpenResult ? (text) => linkPreview(text, onOpenResult) : undefined}
              />
              {activeRun && showStreamingCursor && <StreamingCursor />}
            </div>
          ) : null}
        </StudioRunActivity>

        {activeProblem?.kind === "studio-error" && turnStatus === "failed" && terminalContent && (!loading || !activityEvents?.length) ? (
          <div ref={contentRef} className="x-sse-response x-studio-terminal-content mt-2 text-[15px] leading-[1.6]">
            <MarkdownRenderer content={formatStudioProseForDisplay(terminalContent)} suppressHorizontalRules />
          </div>
        ) : null}

        {!minimal && turnStatus !== "failed" && filePlannerPlan && <PlannerPlanCard plan={filePlannerPlan} language={language} />}
        {editedFiles}

        {/* Retry changes the available action, not the historical failure reason. */}
        {activeProblem?.kind === "studio-error" && turnStatus === "failed" ? (
          <TerminalProblemSummary problem={activeProblem} onRetry={onRetry} language={language} />
        ) : activeProblem ? (
          <InlineErrorAlert language={language} title={activeProblem.title} message={activeProblem.message} onRetry={onRetry} />
        ) : inlinePlannerPlan ? (
          <div style={{ paddingTop: 2 }}>
            <PlannerPlanCard plan={inlinePlannerPlan} language={language} />
          </div>
        ) : null}

        {/* Interactive options (clickable only on the last message) */}
        {options && options.length > 0 && <OptionCards options={options} onSelect={onSelectOption ?? (() => {})} disabled={!isLast} />}

        {/* Planner clarify — shown inline with the Planner bubble. Resumes
            the paused orchestrator via /api/agent/build/answer on submit. */}
        {publicQuestions && publicQuestions.length > 0 && questionAgent && (
          <QuestionCard
            language={language}
            agent={{
              key: questionAgent.key,
              name: questionAgent.name,
              ...(isProductIdentity(questionAgent) ? {} : { role }),
              initial: questionAgent.initial,
              color: questionAgent.color,
            }}
            questions={publicQuestions}
            historyOnly={!isLast || !onSubmitAnswers || Boolean(planDraft || turnStatus)}
            loading={planLoading}
            {...(answers || skippedQuestions ? { submittedAnswers: answers ?? {} } : {})}
            skipped={skippedQuestions === true}
            onSubmit={(a) => onSubmitAnswers?.(questionAgent.key, a)}
            onSkip={() => onSubmitAnswers?.(questionAgent.key, { __skip_all: "true" })}
          />
        )}

        {planDraft && displayAgent && (
          <PlanDraftCard
            key={planDraft.requestId ?? planDraft.summary}
            language={language}
            summary={planDraft.summary}
            status={planDraft.status}
            historyOnly={!isLast || !onSubmitAnswers || !!turnStatus}
            loading={planLoading}
            onApprove={() => onSubmitAnswers?.(displayAgent.key, { __plan_action: "approve" }, planDraft.requestId)}
            onRevise={(feedback) => onSubmitAnswers?.(displayAgent.key, { __plan_action: "revise", __plan_feedback: feedback }, planDraft.requestId)}
          />
        )}

        {/* Build plan card */}
        {plan && onApprovePlan && onRevisePlan && <PlanCard language={language} plan={plan} onApprove={onApprovePlan} onRevise={onRevisePlan} loading={planLoading} />}
      </div>
    </div>
  );
}
