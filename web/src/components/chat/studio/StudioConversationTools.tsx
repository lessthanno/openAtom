"use client";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

import { teammates, type Teammate } from "@/lib/agentMentions";
import { useRef, useState } from "react";

import { AgentPortrait } from "@/components/shared/AgentPortrait";

import { canonicalizeProductIdentity, studioRoleLabel } from "@/lib/agentIdentity";
import type { ChatMessage } from "@/lib/types";
import { StudioIcon, StudioPopover } from "./StudioHeader";

export function composerHint(history: ChatMessage[], language?: StudioUiLanguage) {
  const agent = history
    .slice()
    .reverse()
    .find((message) => message.role === "assistant" && message.agent)?.agent;
  if (language === "zh") {
    return !agent || agent.key === "studio-system" ? "你想修改什么？" : `告诉 ${canonicalizeProductIdentity(agent).name} 你想修改的内容…`;
  }
  if (!agent || agent.key === "studio-system") return "What would you like to change?";
  return `Tell ${canonicalizeProductIdentity(agent).name} what to change…`;
}

type DraftTools = { language?: StudioUiLanguage; query: string; onMention: (agent: Teammate) => void; onInsert: (value: string) => void; disabled: boolean };

export function StudioAttachments({ query, onInsert, onMention, disabled, language }: DraftTools) {
  const zh = language === "zh";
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
            setError(zh ? "请选择包含 1 至 4000 个字符的 TXT 或 MD 文件。" : "Choose a TXT or MD file with 1–4000 characters.");
          }
        }}
      />
      <button type="button" disabled={disabled} onClick={() => file.current?.click()} title={zh ? "插入文本文件" : "Insert text file"} aria-label={zh ? "插入文本文件" : "Insert text file"}>
        <StudioIcon name="plus" />
      </button>
      {!disabled && (
        <StudioPopover label={zh ? "提及团队成员" : "Mention a teammate"} trigger={<span>@</span>}>
          {teammates
            .filter((t) => t.name.toLowerCase().startsWith(query))
            .map((agent) => (
              <button type="button" key={agent.key} onClick={() => onMention(agent)}>
                <AgentPortrait agentKey={agent.key} size={24} />
                {agent.name}
                <small>{studioRoleLabel(agent.role, language)}</small>
              </button>
            ))}
        </StudioPopover>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function StudioSuggestions({ project, onInsert, language }: { language?: StudioUiLanguage; project: string; onInsert: (v: string) => void }) {
  const prompts = language === "zh" ? [
    ["深色模式", `为「${project}」添加浅色和深色模式切换，重新打开时保留我的选择。`],
    ["手机布局", `优化「${project}」的手机窄屏布局，保留所有现有功能，避免横向滚动。`],
    ["无障碍", `检查并修复「${project}」的键盘操作、文字对比度和焦点显示问题。`],
  ] : [
    ["Dark mode", `Add a light and dark theme switch to ${project}. Remember the setting across visits.`],
    ["Mobile layout", `Optimize ${project} for narrow phone screens. Keep all current features and prevent horizontal scrolling.`],
    ["Accessibility", `Check ${project} for keyboard navigation, readable contrast and clear focus states. Fix the issues you find.`],
  ];
  return (
    <div className="oa-suggestions flex flex-wrap gap-1.5 px-px pt-1 pb-2" aria-label={language === "zh" ? "修改建议" : "Suggested edits"}>
      {prompts.map(([label, prompt]) => (
        <button
          type="button"
          key={label}
          className="shrink-0 rounded-[7px] border border-[#e1e0df] bg-transparent px-[11px] py-[3px] text-sm leading-5 whitespace-nowrap shadow-[0_2px_3px_#00000006] hover:bg-white @max-[390px]:px-1.5 @max-[390px]:text-xs"
          title={prompt}
          onClick={() => onInsert(prompt)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
