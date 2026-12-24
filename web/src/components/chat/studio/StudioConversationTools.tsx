"use client";

import { teammates, type Teammate } from "@/lib/agentMentions";
import { useRef, useState } from "react";

import { AgentPortrait } from "@/components/shared/AgentPortrait";

import { canonicalizeProductIdentity } from "@/lib/agentIdentity";
import type { ChatMessage } from "@/lib/types";
import { StudioIcon, StudioPopover } from "./StudioHeader";

export function composerHint(history: ChatMessage[]) {
  const agent = history
    .slice()
    .reverse()
    .find((message) => message.role === "assistant" && message.agent)?.agent;
  if (!agent || agent.key === "studio-system") return "What would you like to change?";
  return `Tell ${canonicalizeProductIdentity(agent).name} what to change…`;
}

type DraftTools = { query: string; onMention: (agent: Teammate) => void; onInsert: (value: string) => void; disabled: boolean };

export function StudioAttachments({ query, onInsert, onMention, disabled }: DraftTools) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  return (
    <div className="oa-tools relative flex min-w-0 items-center gap-1 text-[19px] text-[#60605d] [&_.oa-panel]:top-auto [&_.oa-panel]:bottom-[calc(100%+8px)] [&_.oa-panel]:left-[-28px] [&_.oa-panel]:min-w-[188px] [&_summary]:justify-center [&_summary]:size-[30px] [&>button]:inline-flex [&>button]:size-[30px] [&>button]:items-center [&>button]:justify-center [&>button]:rounded-lg [&>button]:text-[#525250] [&>button:hover]:bg-[#eaeae8] [&>button:disabled]:opacity-45 [&_small]:text-[11px] [&_small]:text-[#888] [&_[role=alert]]:text-[11px] [&_[role=alert]]:text-[#ab3931] [&_[role=alert]]:leading-tight">
      <input
        type="file"
        hidden
        accept=".txt,.md,text/plain,text/markdown"
        ref={file}
        onChange={async (e) => {
          const selected = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!selected) return;
          setError("");
          try {
            if (!/\.(txt|md)$/i.test(selected.name) || selected.size > 16000) throw new Error();
            const text = (await selected.text()).trim();
            if (!text || text.length > 4000) throw new Error();
            onInsert(text);
          } catch {
            setError("Choose a TXT or MD file with 1–4000 characters.");
          }
        }}
      />
      <button type="button" disabled={disabled} onClick={() => file.current?.click()} title="Insert text file" aria-label="Insert text file">
        <StudioIcon name="plus" />
      </button>
      {!disabled && (
        <StudioPopover label="Mention a teammate" trigger={<span>@</span>}>
          {teammates
            .filter((t) => t.name.toLowerCase().startsWith(query))
            .map((agent) => (
              <button type="button" key={agent.key} onClick={() => onMention(agent)}>
                <AgentPortrait agentKey={agent.key} size={24} />
                {agent.name}
                <small>{agent.role}</small>
              </button>
            ))}
        </StudioPopover>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function StudioSuggestions({ project, onInsert }: { project: string; onInsert: (v: string) => void }) {
  const prompts = [
    ["Add dark mode", `Add a light and dark theme switch to ${project}. Remember the setting across visits.`],
    ["Mobile layout", `Optimize ${project} for narrow phone screens. Keep all current features and prevent horizontal scrolling.`],
    ["Accessibility", `Check ${project} for keyboard navigation, readable contrast and clear focus states. Fix the issues you find.`],
  ];
  return (
    <div className="oa-suggestions flex gap-2 overflow-x-auto px-px pt-1 pb-2 [scrollbar-width:none] [scroll-snap-type:x_proximity]" aria-label="Suggested edits">
      {prompts.map(([label, prompt]) => (
        <button
          type="button"
          key={label}
          className="shrink-0 snap-start rounded-[7px] border border-[#e1e0df] bg-transparent px-[11px] py-[3px] text-sm leading-5 whitespace-nowrap shadow-[0_2px_3px_#00000006] hover:bg-white @max-[390px]:px-2 @max-[390px]:text-xs"
          title={prompt}
          onClick={() => onInsert(prompt)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
