"use client";

import { useState } from "react";
import type { ChooseDecision } from "@atoms-demo/decision-primitive";
import { decisionCard, decisionOption, decisionOptions, decisionPrimaryBtn, decisionPrompt } from "./styles";

export function ChooseRenderer({
  decision,
  onSubmit,
  disabled,
}: {
  decision: ChooseDecision;
  onSubmit: (id: string, value: string | string[]) => void;
  disabled?: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (v: string) => {
    if (decision.multi) {
      setSelected((s) => (s.includes(v) ? s.filter((x) => x !== v) : [...s, v]));
    } else {
      onSubmit(decision.id, v);
    }
  };
  return (
    <div className={`${decisionCard} x-decision x-decision-choose`}>
      <div className={decisionPrompt}>{decision.prompt}</div>
      <div className={decisionOptions}>
        {decision.options.map((opt) => (
          <label key={opt.value} className={`${decisionOption}${selected.includes(opt.value) ? " on" : ""}`}>
            <input
              type={decision.multi ? "checkbox" : "radio"}
              name={decision.id}
              value={opt.value}
              checked={selected.includes(opt.value)}
              disabled={disabled}
              onChange={() => toggle(opt.value)}
            />
            <span>{opt.label}</span>
          </label>
        ))}
      </div>
      {decision.multi && (
        <button type="button" className={`${decisionPrimaryBtn} justify-self-start`} disabled={disabled || selected.length === 0} onClick={() => onSubmit(decision.id, selected)}>
          Submit
        </button>
      )}
    </div>
  );
}
