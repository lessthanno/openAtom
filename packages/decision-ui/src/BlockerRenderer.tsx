"use client";

import type { BlockerDecision } from "@atoms-demo/decision-primitive";
import { decisionBlocker, decisionCard, decisionIcon, decisionIconTone, decisionPrimaryBtn, decisionPrompt } from "./styles";

const ICON: Record<BlockerDecision["severity"], string> = {
  info: "i",
  warn: "!",
  error: "x",
};

export function BlockerRenderer({ decision, onAcknowledge, disabled }: { decision: BlockerDecision; onAcknowledge: (id: string) => void; disabled?: boolean }) {
  return (
    <div className={`${decisionCard} ${decisionBlocker} x-decision x-decision-blocker sev-${decision.severity}`}>
      <span className={`${decisionIcon} ${decisionIconTone[decision.severity]}`} aria-hidden>
        {ICON[decision.severity]}
      </span>
      <div className={decisionPrompt}>{decision.prompt}</div>
      <button type="button" className={`${decisionPrimaryBtn} col-start-2 justify-self-start`} disabled={disabled} onClick={() => onAcknowledge(decision.id)}>
        Got it
      </button>
    </div>
  );
}
