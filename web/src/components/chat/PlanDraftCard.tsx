"use client";

import * as React from "react";
import { useState, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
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
    const sentences = new Intl.Segmenter("en", { granularity: "sentence" }).segment(children);
    return <>{Array.from(sentences, ({ index, segment }) => <p key={index}>{segment}</p>)}</>;
  },
};

export function PlanDraftCard({
  summary,
  status,
  historyOnly,
  loading,
  onApprove,
  onRevise,
}: {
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
  return (
    <ReviewCard key={history ? "history" : "active"} title="Plan" history={history} detail={approved ? "Approved" : history ? undefined : "Awaiting approval"}>
      <div
        role="region"
        aria-label="Plan details"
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
              aria-label="Plan revisions"
              value={feedback}
              disabled={loading}
              onChange={(event) => setFeedback(event.currentTarget.value)}
              placeholder="Describe what to change…"
              rows={3}
            />
          )}
          <div className="flex items-center justify-between gap-2 whitespace-nowrap @max-[275px]:[&_button]:px-2 @max-[230px]:[&_button]:text-xs">
            <button type="button" disabled={loading || !onRevise} className={secondaryAction} onClick={() => setRevising(!revising)}>
              {revising ? "Cancel" : <>Revise<span className="whitespace-pre @max-[230px]:sr-only"> plan</span></>}
            </button>
            {revising ? (
              <button type="button" disabled={loading || !feedback.trim()} className={primaryAction} onClick={() => onRevise?.(feedback.trim())}>
                {loading ? "Revising…" : "Submit revision"}
              </button>
            ) : (
              <button type="button" disabled={loading || !onApprove} className={primaryAction} onClick={onApprove}>
                {loading ? "Submitting…" : "Approve and start"}
              </button>
            )}
          </div>
        </div>
      )}
    </ReviewCard>
  );
}
