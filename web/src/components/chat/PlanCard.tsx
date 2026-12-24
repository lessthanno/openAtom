"use client";

import * as React from "react";
import type { PlanData } from "@/lib/types";
import { PlanDraftCard } from "./PlanDraftCard";

const TEMPLATE_LABELS: Record<string, string> = {
  "form-result": "Form result",
  chat: "Chat",
  dashboard: "Dashboard",
  "upload-result": "Upload result",
  scheduler: "Scheduler",
};

export function PlanCard({
  plan,
  onApprove,
  onRevise,
  loading,
}: {
  plan: PlanData;
  onApprove: () => void;
  onRevise: (feedback: string) => void;
  loading?: boolean;
}) {
  const sections = [
    ["Template", TEMPLATE_LABELS[plan.template] ?? plan.template],
    ["Features", plan.features.join("\n")],
    ["Inputs", plan.inputs.map((item) => item.label + " (" + item.type + ")").join("\n")],
    ["Output", plan.outputFormat],
    ["AI role", plan.personality],
  ];
  return (
    <PlanDraftCard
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
