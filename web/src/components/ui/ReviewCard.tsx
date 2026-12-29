"use client";

import * as React from "react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isStudioConversationNearBottom, revealStudioQuestion } from "@/lib/studioConversationScroll";

export const reviewAction =
  "inline-flex min-h-9 items-center justify-center rounded-lg px-4 py-2 text-[13px] leading-5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4362f6] disabled:cursor-not-allowed disabled:opacity-50";
export const primaryAction = reviewAction + " bg-[#4262f5] text-white hover:enabled:bg-[#3452dd]";
export const secondaryAction = reviewAction + " bg-[#f2f2f1] text-[#474746] hover:enabled:bg-[#e8e8e7]";
export const answerField =
  "block w-full resize-y rounded-lg border border-transparent bg-[#f6f6f5] px-3 py-2.5 text-[14px] leading-[1.55] text-[#252525] placeholder:text-[#969693] focus:border-[#99abff] focus:outline-none";

export function ReviewCard({
  title,
  detail,
  questionStep,
  history,
  action,
  children,
}: {
  title: "Questions" | "Plan" | "需求确认" | "计划";
  detail?: string;
  questionStep?: number;
  history: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!history);
  const body = useId();
  const card = useRef<HTMLElement>(null);
  const openedAtTail = useRef(false);
  const questionAnchor = useRef(0);
  const lastStep = useRef(open ? questionStep : undefined);

  useLayoutEffect(() => {
    const changed = open && questionStep !== undefined && lastStep.current !== questionStep;
    lastStep.current = open ? questionStep : undefined;
    const node = card.current;
    if (!node) return;
    if (!open && openedAtTail.current) {
      openedAtTail.current = false;
      const pane = node.closest<HTMLElement>(".x-msgs-scroll");
      if (pane) pane.scrollTop = pane.scrollHeight;
    }
    if (!changed) return;
    const scroller = node.closest<HTMLElement>(".x-msgs-scroll");
    if (scroller) {
      revealStudioQuestion(scroller, node);
      questionAnchor.current = scroller.scrollTop;
    }
  }, [open, questionStep]);
  return (
    <section
      ref={card}
      aria-label={title}
      data-pending-question={open && !history && questionStep !== undefined ? questionStep : undefined}
      className="mt-3 min-w-0 rounded-xl border border-[#e2e2e0] bg-white p-4 text-left text-sm leading-5 text-[#242424] [overflow-wrap:anywhere]"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left text-[15px] font-semibold focus-visible:outline-2 focus-visible:outline-[#4262f5]"
          aria-label={title}
          aria-controls={body}
          aria-expanded={open}
          data-history-question={history && questionStep !== undefined ? "" : undefined}
          onClick={() => {
            if (history && questionStep !== undefined) {
              const pane = card.current?.closest<HTMLElement>(".x-msgs-scroll");
              // If the reader moved away from the question, respect their position.
              openedAtTail.current = Boolean(pane && (open
                ? openedAtTail.current && Math.abs(pane.scrollTop - questionAnchor.current) <= 2
                : isStudioConversationNearBottom(pane)));
            }
            setOpen(!open);
          }}
        >
          {title}
          <svg aria-hidden="true" className={open ? "rotate-180" : ""} width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path d="m4 6 4 4 4-4" stroke="#797977" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {detail && <span className="ml-auto shrink-0 whitespace-nowrap text-[12px] font-normal text-[#767675] tabular-nums">{open ? detail : detail.split(" · ")[0]}</span>}
        </button>
        {open && action}
      </div>
      <div id={body} hidden={!open} className="mt-3 border-t border-[#eeeeec] pt-4">{children}</div>
    </section>
  );
}
