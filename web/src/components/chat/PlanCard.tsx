"use client";

import * as React from "react";
import type { PlanData } from "@/lib/types";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { PlanDraftCard } from "./PlanDraftCard";

const TEMPLATE_LABELS: Record<string, Record<StudioUiLanguage, string>> = {
  "form-result": { zh: "表单结果", en: "Form result" },
  chat: { zh: "对话", en: "Chat" },
  dashboard: { zh: "数据看板", en: "Dashboard" },
  "upload-result": { zh: "上传结果", en: "Upload result" },
  scheduler: { zh: "日程安排", en: "Scheduler" },
};
const INPUT_TYPES = new Map([
  ["text", "文本"], ["textarea", "多行文本"], ["number", "数字"], ["email", "邮箱"], ["file", "文件"],
  ["date", "日期"], ["checkbox", "复选框"], ["select", "下拉选择"], ["radio", "单选"], ["url", "网址"],
]);

export function PlanCard({
  language = "en",
  plan,
  onApprove,
  onRevise,
  loading,
}: {
  language?: StudioUiLanguage;
  plan: PlanData;
  onApprove: () => void;
  onRevise: (feedback: string) => void;
  loading?: boolean;
}) {
  const zh = language === "zh";
  const sections = [
    [zh ? "模板" : "Template", TEMPLATE_LABELS[plan.template]?.[language] ?? plan.template],
    [zh ? "功能" : "Features", plan.features.join("\n")],
    [zh ? "输入" : "Inputs", plan.inputs.map(({ label, type }) => zh ? `${label}（${INPUT_TYPES.get(type) ?? type}）` : `${label} (${type})`).join("\n")],
    [zh ? "输出" : "Output", plan.outputFormat],
    [zh ? "AI 角色" : "AI role", plan.personality],
  ];
  return (
    <PlanDraftCard
      language={language}
      summary={
        <>
          <strong>{plan.name}</strong>
          <p>{plan.description}</p>
          <dl className="mt-3 grid gap-3">
            {sections.map(([heading, content]) => content && (
              <div key={heading}>
                <dt className="text-xs text-[#737371]">{heading}</dt>
                <dd>{content}</dd>
              </div>
            ))}
          </dl>
        </>
      }
      status="awaiting_approval"
      onApprove={onApprove}
      onRevise={onRevise}
      loading={loading}
    />
  );
}
