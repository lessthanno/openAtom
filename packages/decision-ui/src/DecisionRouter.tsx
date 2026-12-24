"use client";

import type { Decision } from "@atoms-demo/decision-primitive";
import { AskRenderer } from "./AskRenderer";
import { ChooseRenderer } from "./ChooseRenderer";
import { ChecklistRenderer } from "./ChecklistRenderer";
import { BlockerRenderer } from "./BlockerRenderer";

export type DecisionResponse = string | string[];

export function DecisionRouter({
  decision,
  onSubmit,
  disabled,
}: {
  decision: Decision;
  onSubmit: (id: string, value: DecisionResponse) => void;
  disabled?: boolean;
}) {
  // exactOptionalPropertyTypes rejects `disabled={undefined}`; spread only when the prop is set.
  const dis = disabled === undefined ? {} : { disabled };
  switch (decision.type) {
    case "ask":
      return <AskRenderer decision={decision} onSubmit={onSubmit} {...dis} />;
    case "choose":
      return <ChooseRenderer decision={decision} onSubmit={onSubmit} {...dis} />;
    case "checklist":
      return <ChecklistRenderer decision={decision} onSubmit={onSubmit} {...dis} />;
    case "blocker":
      return <BlockerRenderer decision={decision} onAcknowledge={(id) => onSubmit(id, "ack")} {...dis} />;
    default: {
      const _exhaustive: never = decision;
      return null;
    }
  }
}
