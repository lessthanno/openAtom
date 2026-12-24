import { useId, useState, type ReactNode } from "react";
import { MarkdownRenderer } from "@/components/shared/MarkdownRenderer";
import {
  classifyStudioToolKind,
  projectStudioActivityTimeline,
  sanitizeStudioActivityNarration,
  type StudioActivityWorkGroup,
  type StudioToolKind,
  type StudioUiLanguage,
} from "@/lib/studioActivityTimeline";
import type { ChatMessage } from "@/lib/types";
import { summarizeToolCall } from "./message-content";

function studioToolPresentation(
  tool: NonNullable<ChatMessage["toolCalls"]>[number],
  language: StudioUiLanguage
): { kind: StudioToolKind; action: string; detail: string } {
  const name = tool.name.trim();
  const kind = classifyStudioToolKind(name);
  const rawDetail = summarizeToolCall(tool).replaceAll("/home/user/app/", "");
  const detail = kind === "search" ? rawDetail.replace(/\\\|/g, " · ") : rawDetail;
  if (language === "zh") {
    const actions = { read: "读取文件", search: "搜索", edit: "更新文件", run: "在终端中运行命令", other: name || "执行操作" };
    return { kind, action: actions[kind], detail };
  }
  if (kind === "read") return { kind, action: tool.state === "running" ? "Reading" : "Read", detail };
  if (kind === "search") return { kind, action: tool.state === "running" ? "Searching" : "Search", detail };
  if (kind === "edit") return { kind, action: tool.state === "running" ? "Editing" : "Edit", detail };
  if (kind === "run") return { kind, action: tool.state === "running" ? "Running" : "Run", detail };
  return { kind, action: name || (tool.state === "running" ? "Working" : "Done"), detail };
}

function studioToolFilePath(tool: NonNullable<ChatMessage["toolCalls"]>[number], kind: StudioToolKind): string | null {
  if (kind !== "read" && kind !== "edit") return null;
  const explicitPath = typeof tool.meta?.path === "string" ? tool.meta.path.trim() : "";
  const summary = typeof tool.meta?.summary === "string" ? tool.meta.summary.trim() : "";
  const candidate = explicitPath || summary;
  if (!candidate || candidate.includes("\n") || !/^(?:\/home\/user\/app\/)?[A-Za-z0-9_@./-]+$/.test(candidate)) return null;
  return candidate.replace(/^\/home\/user\/app\//, "");
}

function studioToolOutput(tool: NonNullable<ChatMessage["toolCalls"]>[number], kind: StudioToolKind): string {
  if (kind !== "run") return "";
  const liveOutput = typeof tool.meta?.output === "string" ? tool.meta.output : "";
  const finalOutput = typeof tool.meta?.text === "string" ? tool.meta.text : "";
  return (liveOutput || finalOutput).trimEnd();
}

function isInspectableStudioCommand(tool: NonNullable<ChatMessage["toolCalls"]>[number], kind: StudioToolKind, output: string): boolean {
  if (kind !== "run") return false;
  const command = typeof tool.meta?.summary === "string" ? tool.meta.summary.trim() : "";
  const highSignal = /(?:^|\s)(?:pnpm|npm|yarn|bun|next|vitest|jest|playwright|tsc|eslint)(?:\s|$)|\b(?:test|build|type-check|lint|install|dev|start)\b/i.test(
    command
  );
  if (highSignal) return true;
  const lowSignal = /(?:^|&&|\|\||;|\|)\s*(?:grep|rg|find|ls|pwd|which|cat|head|tail)(?:\s|$)/i.test(command);
  if (lowSignal) return false;
  return tool.state === "running" || Boolean(output);
}

function StudioActivityIcon({ kind, state }: { kind: StudioToolKind; state: "running" | "done" | "error" }) {
  if (state === "running") return <span className="x-studio-activity-spinner size-[15px] shrink-0 animate-[x-studio-run-spin_850ms_linear_infinite] rounded-full border-[1.5px] border-[var(--border-strong,#dadad8)] border-r-current" aria-hidden="true" />;
  if (state === "error")
    return (
      <span className="x-studio-activity-error inline-flex size-[15px] shrink-0 items-center justify-center rounded-full border border-current text-[10px] font-bold text-[#ba3e2b]" aria-hidden="true">
        !
      </span>
    );

  const paths: Record<StudioToolKind, ReactNode> = {
    read: <path d="M6 2.5h8l5.5 5.6V20a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V4A1.5 1.5 0 0 1 6 2.5ZM14 3v5h5" />,
    search: (
      <>
        <circle cx="10.5" cy="10.5" r="5.5" />
        <path d="m15 15 4 4" />
      </>
    ),
    edit: (
      <>
        <path d="M6 2.5h8l5.5 5.6V20a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V4A1.5 1.5 0 0 1 6 2.5ZM14 3v5h5" />
        <path d="M8.5 13a3.6 3.6 0 0 1 6.3-1l.8 1M15.6 11v2.2h-2.2M15.5 15a3.6 3.6 0 0 1-6.3 1l-.8-1M8.4 17v-2.2h2.2" />
      </>
    ),
    run: <path d="m5 2.8-2.5 3L5 8.7m4.5-5.9 2.6 3-2.6 2.9M3.5 12v6.3A2.7 2.7 0 0 0 6.2 21H18a2.7 2.7 0 0 0 2.7-2.7V6.5A2.7 2.7 0 0 0 18 3.8h-2" />,
    other: <path d="M6 2.5h8l5.5 5.6V20a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V4A1.5 1.5 0 0 1 6 2.5ZM14 3v5h5" />,
  };

  return (
    <svg
      className="x-studio-activity-icon size-[15px] shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[kind]}
    </svg>
  );
}

function StudioToolActivityItem({
  tool,
  onOpenFile,
  language,
}: {
  language: StudioUiLanguage;
  tool: Extract<NonNullable<ChatMessage["activityEvents"]>[number], { kind: "tool" }>;
  onOpenFile?: (path: string) => void;
}) {
  const [outputOpen, setOutputOpen] = useState(false);
  const item = studioToolPresentation(tool, language);
  const showDetail = item.detail && item.detail !== "Done" && item.detail !== "Running…" && item.detail !== "Error";
  const filePath = studioToolFilePath(tool, item.kind);
  const opensSource = Boolean(filePath && onOpenFile && tool.state !== "error");
  const output = studioToolOutput(tool, item.kind);
  const opensOutput = !opensSource && isInspectableStudioCommand(tool, item.kind, output);
  const rowContent = (
    <>
      <StudioActivityIcon kind={item.kind} state={tool.state} />
      <span className="x-studio-activity-copy flex min-w-0 items-baseline gap-2">
        <span className="x-studio-activity-action max-w-full shrink-0 truncate">{item.action}</span>
        {showDetail && (
          <span className="x-studio-activity-detail min-w-0 truncate" title={item.detail}>
            {item.detail}
          </span>
        )}
      </span>
    </>
  );

  return (
    <div role="listitem" className="x-studio-activity-item min-w-0">
      {opensSource && filePath ? (
        <button
          type="button"
          className={`x-studio-activity-row is-${tool.state} is-file flex h-9 w-full min-w-0 cursor-pointer items-center gap-[5px] bg-transparent p-0 text-left text-sm leading-5 hover:text-[#353533] ${tool.state === "error" ? "text-[#ba3e2b]" : ""}`}
          onClick={() => onOpenFile?.(filePath)}
          title={`${language === "zh" ? "打开" : "Open"} ${filePath}`}
        >
          {rowContent}
        </button>
      ) : opensOutput ? (
        <button
          type="button"
          className={`x-studio-activity-row is-${tool.state} is-output-toggle flex h-9 w-full min-w-0 cursor-pointer items-center gap-[5px] bg-transparent p-0 text-left text-sm leading-5 hover:text-[#353533] ${tool.state === "error" ? "text-[#ba3e2b]" : ""}`}
          onClick={() => setOutputOpen((current) => !current)}
          aria-expanded={outputOpen}
          title={language === "zh" ? (outputOpen ? "隐藏命令输出" : "查看命令输出") : outputOpen ? "Hide command output" : "View command output"}
        >
          {rowContent}
        </button>
      ) : (
        <div className={`x-studio-activity-row is-${tool.state} flex h-9 w-full min-w-0 items-center gap-[5px] text-sm leading-5 ${tool.state === "error" ? "text-[#ba3e2b]" : ""}`}>{rowContent}</div>
      )}
      {opensOutput && outputOpen && (
        <div className="x-studio-tool-output mt-1 mb-2.5 ml-[26px] min-w-0 rounded-[10px] border border-[var(--border-color)] bg-[var(--bg-muted)] px-3 pt-2.5 pb-3 text-[var(--text-secondary)]" role="region" aria-label={language === "zh" ? "命令输出" : "Command output"} aria-busy={tool.state === "running"}>
          <span className="x-studio-tool-output-label mr-2.5 mb-[7px] inline-block text-[11px] leading-[1.4] text-[var(--text-tertiary)]">{language === "zh" ? "终端" : "Terminal"}</span>
          {tool.meta?.outputTruncated === true && (
            <span className="x-studio-tool-output-note mr-2.5 mb-[7px] inline-block text-[11px] leading-[1.4] text-[var(--text-tertiary)] before:content-['·_']">{language === "zh" ? "已省略此前的输出" : "Earlier output omitted"}</span>
          )}
          <pre className="m-0 font-mono text-[11.5px] leading-[1.55] break-words whitespace-pre-wrap text-[var(--text-secondary)]">{output || (language === "zh" ? "正在等待输出…" : "Waiting for output…")}</pre>
        </div>
      )}
    </div>
  );
}

function StudioWorkGroup({
  group,
  onOpenFile,
  responseLanguage,
}: {
  group: StudioActivityWorkGroup;
  onOpenFile?: (path: string) => void;
  responseLanguage: StudioUiLanguage;
}) {
  const [open, setOpen] = useState(true);
  const listId = useId();
  const zh = responseLanguage === "zh";
  const narration = group.narration ? sanitizeStudioActivityNarration(group.narration.content) : "";
  const extra = group.tools.length - 1;
  const toggleLabel = open ? (zh ? "隐藏" : "Hide") : zh ? `显示 ${extra} 个更多` : `Show ${extra} more`;
  const hiddenError = !open && group.tools.slice(1).some((tool) => tool.state === "error");
  if (!narration && !group.tools.length) return null;

  return (
    <div className="x-studio-activity-group relative min-w-0 before:absolute before:top-2 before:left-[-20px] before:size-2 before:rounded-full before:bg-[#e8e8e6] before:shadow-[0_0_0_4px_#f8f8f7]" role="listitem">
      {narration && (
        <div className="x-studio-activity-narrative text-sm leading-6 break-words [--text-primary:currentColor]">
          <MarkdownRenderer content={narration} />
        </div>
      )}
      {group.tools.length > 0 && (
        <div className={`x-studio-activity-card relative min-w-0 rounded-lg border border-[#efefed] px-3 py-1 [container-type:inline-size] ${narration ? "mt-2" : ""}`}>
          {extra > 0 && (
            <button
              type="button"
              className="x-studio-activity-group-toggle absolute top-2 right-3 z-[1] inline-flex min-h-6 items-center gap-1 rounded-lg border border-[#efefed] bg-[#f8f8f7] px-1.5 py-0.5 text-xs leading-[18px] text-[#1c1c1b] hover:bg-[#efefed] [&[aria-expanded=true]_svg]:rotate-180"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen((value) => !value)}
            >
              {hiddenError && (
                <span role="img" aria-label={zh ? "包含失败的操作" : "Contains failed actions"} className="x-studio-activity-error inline-flex size-[15px] items-center justify-center rounded-full border border-current text-[10px] font-bold text-[#ba3e2b]">
                  !
                </span>
              )}
              {toggleLabel}
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          <div id={listId} className={`x-studio-activity-group-tools ${extra > 0 ? "[&_.x-studio-activity-row]:pr-20" : ""} ${extra > 0 && !open ? "[&_.x-studio-activity-item:not(:first-child)]:hidden [&_.x-studio-activity-row]:pr-[134px]" : ""}`} role="list">
            {group.tools.map((tool, index) => (
              <StudioToolActivityItem key={tool.id ?? `${tool.name}-${index}`} tool={tool} onOpenFile={onOpenFile} language={responseLanguage} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function StudioActivityTimeline({
  events,
  onOpenFile,
  responseLanguage = "en",
}: {
  events: NonNullable<ChatMessage["activityEvents"]>;
  onOpenFile?: (path: string) => void;
  responseLanguage?: StudioUiLanguage;
}) {
  const { groups } = projectStudioActivityTimeline(events);
  if (groups.length === 0) return null;
  return (
    <div className="x-studio-activity-list relative grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 pl-6 text-[#838383] before:absolute before:inset-y-3 before:left-[7px] before:w-0.5 before:bg-[repeating-linear-gradient(#efefed_0_3px,transparent_3px_5px)] max-[640px]:pl-5 max-[640px]:before:left-[3px]" role="list" aria-label={responseLanguage === "zh" ? "执行记录" : "Build activity"}>
      {groups.map((group) => (
        <StudioWorkGroup key={group.id} group={group} onOpenFile={onOpenFile} responseLanguage={responseLanguage} />
      ))}
    </div>
  );
}
