"use client";

import * as React from "react";
import { useState, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { ReviewCard, answerField, primaryAction, secondaryAction } from "@/components/ui/ReviewCard";

const planText: Components = {
  // A plan is a proposal. Never fetch a model-supplied image or activate a link.
  img: ({ alt }) => alt,
  a: ({ children }) => <>{children}</>,
  p: ({ children }) => {
    // Older plans can arrive as a single paragraph. Only separate complete
    // sentences in plain prose, keeping explicit line breaks and markup intact.
    if (typeof children !== "string" || children.includes("\n") || children.length < 120 || !Intl.Segmenter) {
      return <p>{children}</p>;
    }
    const sentences = new Intl.Segmenter(/\p{Script=Han}/u.test(children) ? "zh" : "en", { granularity: "sentence" }).segment(children);
    return <>{Array.from(sentences, ({ index, segment }) => <p key={index}>{segment}</p>)}</>;
  },
};

export function PlanDraftCard({
  language = "en",
  summary,
  status,
  historyOnly,
  loading,
  onApprove,
  onRevise,
}: {
  language?: StudioUiLanguage;
  summary: ReactNode;
  status: "awaiting_approval" | "approved";
  historyOnly?: boolean;
  loading?: boolean;
  onApprove?: () => void;
  onRevise?: (feedback: string) => void;
}) {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const approved = status === "approved";
  const history = Boolean(historyOnly || approved);
  const zh = language === "zh";
  const detail = approved ? zh ? "已批准" : "Approved" : history ? undefined : zh ? "等待批准" : "Awaiting approval";
  return (
    <ReviewCard key={history ? "history" : "active"} title={zh ? "计划" : "Plan"} history={history} detail={detail}>
      <div
        role="region"
        aria-label={zh ? "计划详情" : "Plan details"}
        tabIndex={0}
        className="max-h-[min(35dvh,20rem)] min-w-0 overflow-y-auto rounded-sm text-[14px] leading-[1.65] whitespace-pre-wrap [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4362f6]"
      >
        {typeof summary === "string" ? (
          <div className="space-y-2 whitespace-normal [&_p]:whitespace-pre-wrap [&_pre]:whitespace-pre-wrap [&_ol]:list-decimal [&_ul]:list-disc [&_ol]:pl-5 [&_ul]:pl-5 [&_li+li]:mt-1 [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold">
            <Markdown components={planText}>{summary}</Markdown>
          </div>
        ) : summary}
      </div>
      {!history && (
        <div className="@container mt-4 grid grid-cols-1 gap-3">
          {revising && (
            <textarea
              className={answerField}
              autoFocus
              aria-label={zh ? "计划修改意见" : "Plan revisions"}
              value={feedback}
              disabled={loading}
              onChange={(event) => setFeedback(event.currentTarget.value)}
              placeholder={zh ? "请说明想修改的地方…" : "Describe what to change…"}
              rows={3}
            />
          )}
          <div className="flex items-center justify-between gap-2 whitespace-nowrap @max-[275px]:[&_button]:px-2 @max-[230px]:[&_button]:text-xs">
            <button type="button" disabled={loading || !onRevise} className={secondaryAction} onClick={() => setRevising(!revising)}>
              {zh ? revising ? "取消" : "修改计划"
                : revising ? "Cancel" : <>Revise<span className="whitespace-pre @max-[230px]:sr-only"> plan</span></>}
            </button>
            {revising ? (
              <button type="button" disabled={loading || !feedback.trim()} className={primaryAction} onClick={() => onRevise?.(feedback.trim())}>
                {zh ? loading ? "正在修改…" : "提交修改" : loading ? "Revising…" : "Submit revision"}
              </button>
            ) : (
              <button type="button" disabled={loading || !onApprove} className={primaryAction} onClick={onApprove}>
                {zh ? loading ? "正在提交…" : "批准并开始" : loading ? "Submitting…" : "Approve and start"}
              </button>
            )}
          </div>
        </div>
      )}
    </ReviewCard>
  );
}
