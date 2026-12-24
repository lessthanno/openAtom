"use client";

import { useState } from "react";
import type { AskDecision } from "@atoms-demo/decision-primitive";
import { decisionCard, decisionInput, decisionPrimaryBtn, decisionPrompt, decisionRow } from "./styles";

export function AskRenderer({ decision, onSubmit, disabled }: { decision: AskDecision; onSubmit: (id: string, value: string) => void; disabled?: boolean }) {
  const [value, setValue] = useState("");
  const submit = () => {
    const v = value.trim();
    if (!v || disabled) return;
    onSubmit(decision.id, v);
  };
  return (
    <div className={`${decisionCard} x-decision x-decision-ask`}>
      <div className={decisionPrompt}>{decision.prompt}</div>
      <div className={decisionRow}>
        <input
          type="text"
          value={value}
          placeholder={decision.placeholder ?? ""}
          disabled={disabled}
          className={decisionInput}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
        />
        <button type="button" className={decisionPrimaryBtn} onClick={submit} disabled={disabled || !value.trim()}>
          Submit
        </button>
      </div>
    </div>
  );
}
