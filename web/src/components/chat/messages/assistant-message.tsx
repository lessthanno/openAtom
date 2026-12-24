import { AgentMentionButton } from "@/components/shared/MentionInput";
import { useRef, useEffect, useMemo, useState } from "react";
import { MessageActions, QuestionCard, StreamingCursor } from "@/components/ui";
import { MarkdownRenderer } from "@/components/shared/MarkdownRenderer";
import {
  buildStudioCompletionFallback,
  formatStudioProseForDisplay,
  studioAssistantContentForDisplay,
  type StudioUiLanguage,
} from "@/lib/studioActivityTimeline";
import { AgentPortrait } from "@/components/shared/AgentPortrait";
import { canonicalizeProductIdentity, isProductIdentity, PRODUCT_NAME } from "@/lib/agentIdentity";
import { isStudioCancelledStopCopy, STUDIO_CANCELLED_STOP_COPY_EN, studioCancelledStopCopyForDisplay } from "@/lib/studioConversationTurns";
import { OptionCards } from "../OptionCards";
import { PlanCard } from "../PlanCard";
import { PlanDraftCard } from "../PlanDraftCard";
import { PlannerPlanCard, parsePlannerPlanFile } from "../PlannerPlanCard";
import type { ChatMessage, OptionCard, PlanData } from "@/lib/types";
import { extractFileOutputs, hasMeaningfulStudioActivity } from "./message-content";
import { extractStructuredFilePreview, extractPlannerPlanFromContent } from "./plan-content";
import { safeFailedTerminalContent, TerminalProblemSummary, InlineErrorAlert } from "./message-problem";
import { StudioRunActivity } from "./run-activity";
import { StudioIcon, StudioPopover } from "../studio/StudioHeader";
import { EditedFilesSummary } from "./edited-files-summary";

// Only link a direct reference to the Preview tab in completed prose.
// Code spans and fenced blocks are handled separately by MarkdownRenderer.
function linkPreview(text: string, open: () => void) {
  const tokens = text.split(/((?<=可在|点击|打开|前往|切换到|查看)预览(?=中|里|页|面板|标签|查看|[，。！])|(?<=\bopen |\bin |\bclick )Preview\b)/gu);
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
  versionCard,
  onOpenResult,
  contentFinalized,
  turnStatus,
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
  retrying = false,
  retried = false,
  onSelectOption,
  onApprovePlan,
  onRevisePlan,
  planLoading,
  onSubmitAnswers,
  onOpenFile,
  plannerPlanJson,
  minimal,
  showStreamingCursor,
  responseLanguage,
  turnStartedAt,
}: {
  content: string;
  versionCard?: React.ReactNode;
  onOpenResult?: (tab: "preview" | "versions") => void;
  contentFinalized?: boolean;
  turnStatus?: ChatMessage["turnStatus"];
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
  retrying?: boolean;
  retried?: boolean;
  onSelectOption?: (option: OptionCard) => void;
  onApprovePlan?: () => void;
  onRevisePlan?: (feedback: string) => void;
  planLoading?: boolean;
  onSubmitAnswers?: (agentKey: string, answers: Record<string, string>) => void;
  onOpenFile?: (path: string) => void;
  plannerPlanJson?: string | null;
  minimal?: boolean;
  showStreamingCursor?: boolean;
  responseLanguage?: StudioUiLanguage;
  turnStartedAt?: number;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [liked, setLiked] = useState<boolean | null>(null);
  const publicContent = useMemo(() => {
    const displayed = studioAssistantContentForDisplay(content, activityEvents, contentFinalized);
    return isStudioCancelledStopCopy(displayed) ? studioCancelledStopCopyForDisplay(displayed) : displayed;
  }, [activityEvents, content, contentFinalized]);
  const extractedFileOutputs = useMemo(() => extractFileOutputs(publicContent), [publicContent]);
  const fileOutputs = useMemo(() => (files !== undefined ? files : extractedFileOutputs), [files, extractedFileOutputs]);
  const structuredFilePreview = useMemo(() => extractStructuredFilePreview(publicContent, fileOutputs), [fileOutputs, publicContent]);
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
  const language = responseLanguage ?? "en";
  const resultLanguage = /[㐀-鿿]/u.test(visibleContent) ? "zh" : language;
  const fallbackSummary =
    !visibleContent && !activeRun && !activeProblem && !inlinePlannerPlan && turnStatus !== "failed"
      ? turnStatus === "cancelled"
        ? STUDIO_CANCELLED_STOP_COPY_EN
        : fileOutputs.length > 0
          ? turnStatus === "completed"
            ? buildStudioCompletionFallback(fileOutputs, language)
            : "Files changed, but completion has not been confirmed. Check Preview before continuing."
          : turnStatus === "completed"
            ? "This run finished, but no final reply arrived. Ask again."
            : ""
      : "";
  const editedFiles = !minimal && !activeRun && fileOutputs.length > 0 && (!filePlannerPlan || turnStatus === "failed") ? (
    <EditedFilesSummary files={fileOutputs} onOpenFile={onOpenFile} />
  ) : null;
  const resultContent = visibleContent || fallbackSummary;
  const showMarkdownSummary = Boolean(resultContent && !activeProblem && !inlinePlannerPlan && (!activeRun || !activityEvents?.length));
  const showAssistantIdentity = Boolean(displayAgent) || (!activeRun && !hasRunActivity && fileOutputs.length === 0 && !turnStatus);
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
  const showSpecialistRole = Boolean(displayAgent && !isProductIdentity(displayAgent));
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
        {/* Build activity belongs to one product identity. Specialist persona
            labels remain available only for non-build conversational turns. */}
        {showAssistantIdentity && (
          <div
            className="oa-identity mb-[15px] ml-[calc(-1*clamp(4px,44cqw-167px,44px))] flex min-h-8 flex-wrap items-center gap-2 text-sm font-[450] text-[#80807e] @max-[390px]:ml-0 @max-[390px]:gap-[5px] [&_.agent-portrait]:mr-1 [&_.agent-portrait]:size-8 [&_.agent-portrait]:rounded-full [&_.agent-portrait]:bg-[#edece8] [&_.agent-portrait]:object-contain [&_.agent-portrait]:p-[3px] [&_time]:text-[13px] [&_time]:whitespace-nowrap @max-[390px]:[&_time]:text-xs"
          >
            {displayAgent ? (
              <>
                <AgentMentionButton agentKey={displayAgent.key} name={displayAgent.name} />
                <span>{displayAgent.name}</span>
                {showSpecialistRole && <em className="studio-agent-role border-l border-[#e0e0dd] pl-2 not-italic">{displayAgent.role}</em>}
              </>
            ) : (
              <>
                <AgentPortrait size={28} />
                <span>{PRODUCT_NAME}</span>
              </>
            )}
            {turnStartedAt && Number.isFinite(turnStartedAt) ? (
              <time title="Turn started">
                {new Date(turnStartedAt).toLocaleString("en-US", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
              </time>
            ) : null}
          </div>
        )}
        {/* Mission caption — "Musk is doing X" / "Engineer is producing SKILL.md".
            Grounds the bubble before any tokens arrive so the user knows the
            agent's job, not just their name. */}
        {showAssistantIdentity && displayAgent?.mission && (
          <div
            style={{
              fontSize: 12,
              color: "var(--text-secondary)",
              marginBottom: 8,
              lineHeight: 1.5,
            }}
          >
            {displayAgent.mission}
          </div>
        )}
        <StudioRunActivity
          loading={loading}
          phase={phase}
          thinking={thinking}
          thinkingDurationMs={thinkingDurationMs}
          toolCalls={toolCalls}
          activityEvents={activityEvents}
          isLast={isLast}
          onOpenFile={onOpenFile}
          responseLanguage={resultLanguage}
          turnStartedAt={turnStartedAt}
          turnStatus={turnStatus}
          editedFiles={turnStatus === "completed" ? editedFiles : null}
        >
          {showMarkdownSummary ? (
            <div
              ref={contentRef}
              className={`x-sse-response x-studio-run-result cursor-text text-base leading-[1.75] text-[var(--text-primary)] select-text${activeRun ? " is-streaming" : ""}`}
            >
              <MarkdownRenderer
                content={formatStudioProseForDisplay(resultContent)}
                suppressHorizontalRules
                renderText={onOpenResult ? (text) => linkPreview(text, () => onOpenResult("preview")) : undefined}
              />
              {activeRun && showStreamingCursor && <StreamingCursor />}
            </div>
          ) : null}
        </StudioRunActivity>

        {/* Retry changes the available action, not the historical failure reason. */}
        {activeProblem?.kind === "studio-error" && turnStatus === "failed" ? (
          <TerminalProblemSummary problem={activeProblem} onRetry={onRetry} retrying={retrying} retried={retried} language={language} />
        ) : activeProblem && !(retrying && turnStatus === "failed") ? (
          <InlineErrorAlert title={activeProblem.title} message={activeProblem.message} onRetry={onRetry} />
        ) : inlinePlannerPlan ? (
          <div style={{ paddingTop: 2 }}>
            <PlannerPlanCard plan={inlinePlannerPlan} />
          </div>
        ) : null}

        {activeProblem?.kind === "studio-error" && turnStatus === "failed" && !retrying && terminalContent && (!loading || !activityEvents?.length) ? (
          <div ref={contentRef} className="x-sse-response x-studio-terminal-content mt-2 text-[15px] leading-[1.6]">
            <MarkdownRenderer content={formatStudioProseForDisplay(terminalContent)} suppressHorizontalRules />
          </div>
        ) : null}

        {!minimal && turnStatus !== "failed" && filePlannerPlan && <PlannerPlanCard plan={filePlannerPlan} />}
        {turnStatus !== "completed" && editedFiles}

        {/* Interactive options (clickable only on the last message) */}
        {options && options.length > 0 && <OptionCards options={options} onSelect={onSelectOption ?? (() => {})} disabled={!isLast} />}

        {/* Planner clarify — shown inline with the Planner bubble. Resumes
            the paused orchestrator via /api/agent/build/answer on submit. */}
        {questions && questions.length > 0 && questionAgent && (!planDraft || Boolean(answers) || skippedQuestions) && (
          <QuestionCard
            agent={{
              key: questionAgent.key,
              name: questionAgent.name,
              ...(isProductIdentity(questionAgent) ? {} : { role: questionAgent.role }),
              initial: questionAgent.initial,
              color: questionAgent.color,
            }}
            questions={questions.map((q) => ({
              id: q.id,
              q: q.q,
              type: q.type,
              ...(q.options ? { options: q.options } : {}),
            }))}
            {...(answers || skippedQuestions ? { submittedAnswers: answers ?? {} } : {})}
            skipped={skippedQuestions === true}
            onSubmit={(a) => onSubmitAnswers?.(questionAgent.key, a)}
            onSkip={() => onSubmitAnswers?.(questionAgent.key, { __skip_all: "true" })}
          />
        )}

        {planDraft && displayAgent && (
          <PlanDraftCard
            key={planDraft.requestId ?? planDraft.summary}
            summary={planDraft.summary}
            status={planDraft.status}
            loading={planLoading || (planDraft.status === "awaiting_approval" && !isLast)}
            onApprove={() => onSubmitAnswers?.(displayAgent.key, { __plan_action: "approve" })}
            onRevise={(feedback) => onSubmitAnswers?.(displayAgent.key, { __plan_action: "revise", __plan_feedback: feedback })}
          />
        )}

        {/* Build plan card */}
        {plan && onApprovePlan && onRevisePlan && <PlanCard plan={plan} onApprove={onApprovePlan} onRevise={onRevisePlan} loading={planLoading} />}

        {versionCard}

        {/* Feedback belongs to a completed answer. During the active SSE turn,
            visibleContent may already contain partial text even though the
            response is not yet stable enough to copy or rate. */}
        {turnStatus !== "failed" && visibleContent && !activeProblem && !activeRun && !isStudioCancelledStopCopy(visibleContent) && (
          <div className="x-msg-actions mt-4 flex opacity-100 max-[640px]:flex [&_.oa-panel]:top-auto [&_.oa-panel]:bottom-[calc(100%+6px)] [&_.oa-panel]:left-[-48px] [&_.oa-panel]:min-w-[132px] [&>div>button]:size-6 @max-[390px]:mt-3 @max-[390px]:[&>div>button]:size-8 pointer-coarse:[&>div>button]:size-9">
            <MessageActions
              onCopy={() => {
                void navigator.clipboard.writeText(visibleContent);
              }}
              onLike={() => setLiked(liked === true ? null : true)}
              onDislike={() => setLiked(liked === false ? null : false)}
              extra={onOpenResult && (
                <StudioPopover label={resultLanguage === "zh" ? "更多" : "More"} trigger={<StudioIcon name="more" />}>
                  <button type="button" onClick={() => onOpenResult("preview")}><StudioIcon name="preview" />{resultLanguage === "zh" ? "预览" : "Preview"}</button>
                  <button type="button" onClick={() => onOpenResult("versions")}><StudioIcon name="history" />{resultLanguage === "zh" ? "版本历史" : "Versions"}</button>
                </StudioPopover>
              )}
              liked={liked}
            />
          </div>
        )}
      </div>
    </div>
  );
}
