"use client";

import * as React from "react";
import { useId, useState } from "react";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { ReviewCard, answerField, primaryAction, secondaryAction } from "./ReviewCard";
import { ThemeChoices, choiceCopy, isThemeQuestion, themeOptions } from "./ThemeChoices";

export interface QuestionCardQuestion {
  id: string;
  q: string;
  type: "choice" | "text";
  options?: string[];
}

export interface QuestionCardProps {
  language?: StudioUiLanguage;
  agent: { key: string; name: string; role?: string; initial: string; color: string };
  reason?: string;
  questions: QuestionCardQuestion[];
  submittedAnswers?: Record<string, string>;
  onSubmit?: (answers: Record<string, string>) => void;
  onSkip?: () => void;
  submitLabel?: string;
  skipLabel?: string;
  skipped?: boolean;
  historyOnly?: boolean;
  loading?: boolean;
}

export function QuestionCard(props: QuestionCardProps) {
  const { questions, submittedAnswers, skipped, historyOnly } = props;
  if (!questions.length) return null;
  const history = Boolean(historyOnly || submittedAnswers || skipped);
  // Remount on acceptance so the archived card starts closed on page one.
  const identity = JSON.stringify([history, questions]);
  return <QuestionSteps key={identity} {...props} history={history} />;
}

function QuestionSteps({
  history,
  language = "en",
  questions,
  reason,
  onSubmit,
  onSkip,
  submittedAnswers,
  submitLabel,
  skipLabel,
  skipped,
  loading,
}: QuestionCardProps & { history: boolean }) {
  const zh = language === "zh";
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    if (history) return {};
    return Object.fromEntries(questions.filter((q) => isThemeQuestion(q.id, q.q)).map((q) => [q.id, themeOptions(q.options, language)[0]]));
  });
  const group = useId();
  const current = questions[step];
  const options = current.options?.filter((option) => option.trim()) ?? [];
  const theme = isThemeQuestion(current.id, current.q);
  const choice = current.type === "choice" && options.length > 0;
  const answer = (history ? submittedAnswers : answers)?.[current.id] ?? "";
  const themes = theme ? themeOptions(options, language, answer) : [];
  const custom = theme && !themes.includes(answer);
  const last = step === questions.length - 1;
  const setAnswer = (value: string) => setAnswers((previous) => ({ ...previous, [current.id]: value }));
  const detail = skipped ? zh ? "已跳过" : "Skipped" : history && submittedAnswers ? zh ? "已回答" : "Answered" : undefined;
  const typeLabel = zh ? theme ? "设计风格" : choice ? "单选" : "文字回答"
    : theme ? "Design style" : choice ? "Single choice" : "Free text";
  const disabled = history || Boolean(loading);
  const canAdvance = last ? questions.every((question) => answers[question.id]?.trim()) : Boolean(answer.trim());

  return (
    <ReviewCard
      history={history}
      title={zh ? "需求确认" : "Questions"}
      questionStep={step}
      detail={[detail, (step + 1) + " / " + questions.length].filter(Boolean).join(" · ")}
      action={!history && onSkip && <button className="shrink-0 rounded px-1 text-xs text-[#717170] hover:underline" type="button" disabled={loading} onClick={onSkip}>{skipLabel ?? (zh ? "跳过" : "Skip")}</button>}
    >
      {reason && !step && <p className="mb-3 text-[13px] text-[#757573]">{reason}</p>}
      <fieldset key={step} className="min-w-0">
        <legend className="mb-3 w-full text-[15px] leading-[1.45] font-medium" aria-live="polite">
          {current.q}{" "}
          <span className="ml-1 inline-block whitespace-nowrap text-xs font-normal text-[#777775]">
            {typeLabel}
          </span>
        </legend>
        {history && (!answer || skipped) ? (
          <p className="text-[13px] text-[#767675]">
            {zh ? skipped ? "已跳过，使用默认设置。" : "未记录回答。"
              : skipped ? "Skipped. Defaults were used." : "No answer recorded."}
          </p>
        ) : theme ? (
          <>
            <ThemeChoices values={themes} value={answer} readOnly={disabled} onChange={setAnswer} language={language} />
            {history && custom && <p className="mt-2 whitespace-pre-wrap">{answer}</p>}
            {!history && !choice && (
              <textarea
                rows={2}
                className={answerField + " mt-2"}
                aria-label={zh ? "自定义设计风格" : "Custom design style"}
                placeholder={zh ? "也可以描述你喜欢的风格…" : "Or describe your own style…"}
                disabled={loading}
                value={custom ? answer : ""}
                onChange={(event) => setAnswer(event.currentTarget.value)}
              />
            )}
          </>
        ) : choice ? (
          <div className="grid gap-1">
            {(history && !options.includes(answer) ? [...options, answer] : options).map((option, index) => {
              const { title, description } = choiceCopy(option);
              return (
                <label key={index} className={`flex min-h-9 items-start gap-2.5 rounded-lg py-1.5 ${disabled ? "" : "cursor-pointer"}`}>
                  <input
                    type="radio"
                    className="mt-[3px] size-[15px] shrink-0 accent-[#4262f5]"
                    name={group}
                    checked={answer === option}
                    disabled={disabled}
                    onChange={() => setAnswer(option)}
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">{title}</span>
                    {description && <span className="mt-0.5 block text-[13px] leading-[1.45] text-[#797977]">{description}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        ) : history ? (
          <p className="whitespace-pre-wrap">{answer}</p>
        ) : (
          <textarea
            rows={3}
            aria-label={current.q}
            placeholder={zh ? "请输入回答…" : "Type your answer…"}
            disabled={loading}
            className={answerField}
            value={answer}
            onChange={(event) => setAnswer(event.currentTarget.value)}
          />
        )}
      </fieldset>
      {(!history || questions.length > 1) && (
        <div className="mt-4 flex items-center gap-2">
          {step > 0 && (
            <button className={secondaryAction} type="button" disabled={!history && loading} onClick={() => setStep(step - 1)}>{zh ? "上一步" : "Back"}</button>
          )}
          {!last ? (
            <button className={primaryAction + " ml-auto"} type="button" disabled={!history && (loading || !canAdvance)} onClick={() => setStep(step + 1)}>{zh ? "下一步" : "Next"}</button>
          ) : !history && (
            <button className={primaryAction + " ml-auto"} type="button" disabled={loading || !canAdvance || !onSubmit} onClick={() => onSubmit?.(answers)}>
              {loading ? zh ? "正在提交…" : "Submitting…" : submitLabel ?? (zh ? "提交" : "Submit")}
            </button>
          )}
        </div>
      )}
    </ReviewCard>
  );
}
