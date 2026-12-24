"use client";

import { useState } from "react";
import type { ChecklistDecision } from "@atoms-demo/decision-primitive";
import { decisionCard, decisionItem, decisionItems, decisionPrimaryBtn, decisionPrompt } from "./styles";

export function ChecklistRenderer({
  decision,
  onSubmit,
  disabled,
}: {
  decision: ChecklistDecision;
  onSubmit: (id: string, checked: string[]) => void;
  disabled?: boolean;
}) {
  const [checked, setChecked] = useState<string[]>([]);
  const toggle = (id: string) => {
    setChecked((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  };
  return (
    <div className={`${decisionCard} x-decision x-decision-checklist`}>
      <div className={decisionPrompt}>{decision.prompt}</div>
      <div className={decisionItems}>
        {decision.items.map((item) => (
          <label key={item.id} className={decisionItem}>
            <input type="checkbox" checked={checked.includes(item.id)} disabled={disabled} onChange={() => toggle(item.id)} />
            <span>{item.label}</span>
          </label>
        ))}
      </div>
      <button type="button" className={`${decisionPrimaryBtn} justify-self-start`} disabled={disabled} onClick={() => onSubmit(decision.id, checked)}>
        Submit
      </button>
    </div>
  );
}
