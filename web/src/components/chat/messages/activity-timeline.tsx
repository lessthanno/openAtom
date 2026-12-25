import type { CodeTarget } from "@/components/chat/workspace/code-target";
import { useId, useState, type ReactNode } from "react";
import { INTERNAL_ACTIVITY_REFERENCE } from "@/lib/activity/narration";
import { MarkdownRenderer } from "@/components/shared/MarkdownRenderer";
import {
  classifyStudioToolKind,
  type StudioActivityWorkGroup,
  type StudioToolKind,
  type StudioUiLanguage,
} from "@/lib/studioActivityTimeline";
import type { ChatMessage } from "@/lib/types";
import { messageFilePath, summarizeToolCall } from "./message-content";

type ToolEvent = Extract<NonNullable<ChatMessage["activityEvents"]>[number], { kind: "tool" }>;

function studioToolPresentation(
  tool: ToolEvent,
  kind: StudioToolKind,
  target: CodeTarget | null,
  language: StudioUiLanguage
): { kind: StudioToolKind; action: string; detail: string } {
  const name = tool.name.trim();
  const rawDetail = (target?.path || target?.command || summarizeToolCall(tool)).replaceAll("/home/user/app/", "");
  const detail = kind === "search" ? rawDetail.replace(/\\\|/g, " · ") : rawDetail;
  if (language === "zh") {
    const actions = { read: "读取文件", search: "搜索", edit: "更新文件", run: "在终端中运行命令", other: name || "执行操作" };
    return { kind, action: actions[kind], detail };
  }
  if (kind === "read") return { kind, action: tool.state === "running" ? "Reading" : "Read", detail };
  if (kind === "search") return { kind, action: tool.state === "running" ? "Searching" : "Search", detail };
  if (kind === "edit") return { kind, action: tool.state === "running" ? "Editing" : "Edit", detail };
  if (kind === "run") return { kind, action: tool.state === "running" ? "Running" : "Run", detail };
  return { kind, action: name || "Action", detail };
}

function toolTarget(tool: ToolEvent, kind: StudioToolKind): CodeTarget | null {
  const toolId = tool.toolCallId || tool.id;
  const meta = tool.meta;
  if (kind === "read" || kind === "edit") {
    const value = typeof meta?.path === "string" && meta.path.trim() ? meta.path : summarizeToolCall(tool);
    const path = messageFilePath(value);
    if (!path) return null;
    const position = value.trim().match(/:(\d+)$/)?.[1];
    const line = Number(meta?.line ?? meta?.offset ?? position);
    return {
      toolId, path, mode: kind === "read" ? "read" : "diff",
      ...(Number.isSafeInteger(line) && line > 0 && { line }),
      ...(typeof meta?.additions === "number" && { additions: meta.additions }),
      ...(typeof meta?.deletions === "number" && { deletions: meta.deletions }),
    };
  }
  if (kind !== "run" && kind !== "search") return null;
  const command = summarizeToolCall(tool);
  const output = [meta?.output, meta?.text].find((value): value is string => typeof value === "string" && Boolean(value));
  return { toolId, path: "", mode: kind === "run" ? "terminal" : "search", command, output };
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
  onOpenCode,
  language,
  toggle,
}: {
  toggle?: ReactNode;
  language: StudioUiLanguage;
  tool: ToolEvent;
  onOpenCode?: (target: CodeTarget) => void;
}) {
  const kind = classifyStudioToolKind(tool.name);
  const source = toolTarget(tool, kind);
  const display = studioToolPresentation(tool, kind, source, language);
  const internal = INTERNAL_ACTIVITY_REFERENCE.test(display.detail);
  const target = internal ? null : source;
  const item = internal ? { ...display, action: language === "zh" ? "检查" : "Check", detail: language === "zh" ? "交付要求" : "Delivery requirements" } : display;
  const showDetail = item.detail && item.detail !== "Done" && item.detail !== "Running…" && item.detail !== "Error";
  const filePath = target?.path;
  const rowContent = (
    <>
      <StudioActivityIcon kind={item.kind} state={tool.state} />
      <span className="x-studio-activity-copy flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="x-studio-activity-action max-w-full shrink-0 truncate text-[13px]">{item.action}</span>
        {showDetail && (
          <span
            className="x-studio-activity-detail min-w-0 truncate text-left text-[13px] text-[var(--text-secondary)]"
            dir={filePath || (item.kind === "search" && item.detail.includes("/")) ? "rtl" : "ltr"}
            title={item.detail}
          >
            <bdi dir="ltr">{item.detail}</bdi>
          </span>
        )}
      </span>
    </>
  );

  return (
    <div role="listitem" className="x-studio-activity-item flex min-w-0 items-center gap-2">
      {target && onOpenCode ? (
        <button
          type="button"
          className={`x-studio-activity-row is-${tool.state} is-file flex h-9 min-w-0 flex-1 [@media(pointer:coarse)]:h-11 cursor-pointer items-center gap-[5px] bg-transparent p-0 text-left text-sm leading-5 hover:text-[#353533] ${tool.state === "error" ? "text-[#ba3e2b]" : ""}`}
          onClick={() => onOpenCode(target)}
          title={`${language === "zh" ? "打开" : "Open"} ${filePath || item.detail || tool.name}`}
        >
          {rowContent}
        </button>
      ) : (
        <div className={`x-studio-activity-row is-${tool.state} flex h-9 min-w-0 flex-1 [@media(pointer:coarse)]:h-11 items-center gap-[5px] text-sm leading-5 ${tool.state === "error" ? "text-[#ba3e2b]" : ""}`}>{rowContent}</div>
      )}
      {toggle}
    </div>
  );
}

function StudioWorkGroup({
  group,
  onOpenCode,
  responseLanguage,
}: {
  group: StudioActivityWorkGroup;
  onOpenCode?: (target: CodeTarget) => void;
  responseLanguage: StudioUiLanguage;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const zh = responseLanguage === "zh";
  const narration = group.narration?.content;
  const extra = group.tools.length - 1;
  const toggleLabel = zh ? (open ? "收起" : `另有 ${extra} 项`) : open ? "Show less" : `Show ${extra} more`;
  const hiddenError = !open && group.tools.slice(1).some((tool) => tool.state === "error");
  if (!narration && !group.tools.length) return null;
  const toggle = extra > 0 && (
    <button
      type="button"
      className="x-studio-activity-group-toggle flex min-h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded-md border border-[var(--border-default)] px-1.5 text-xs text-[var(--text-secondary)] [@media(pointer:coarse)]:min-h-11 hover:text-[var(--text-primary)] [&[aria-expanded=true]_svg]:rotate-180"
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
  );

  return (
    <div className="x-studio-activity-group relative min-w-0 before:absolute before:top-2 before:left-[-20px] before:size-2 before:rounded-full before:bg-[#e8e8e6] before:shadow-[0_0_0_4px_#f8f8f7]" role="listitem">
      {narration && (
        <div className="x-studio-activity-narrative text-sm leading-6 break-words [--text-primary:currentColor]">
          <MarkdownRenderer content={narration} />
        </div>
      )}
      {group.tools.length > 0 && (
        <div className={`x-studio-activity-card min-w-0 rounded-xl border border-[var(--border-default)] px-2.5 py-1 ${narration ? "mt-2" : ""}`}>
          <div id={listId} className="x-studio-activity-group-tools" role="list">
            {(open ? group.tools : group.tools.slice(0, 1)).map((tool, index) => (
              <StudioToolActivityItem key={tool.id} tool={tool} toggle={index === 0 ? toggle : null} onOpenCode={onOpenCode} language={responseLanguage} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function StudioActivityTimeline({
  groups,
  onOpenCode,
  responseLanguage = "en",
}: {
  groups: StudioActivityWorkGroup[];
  onOpenCode?: (target: CodeTarget) => void;
  responseLanguage?: StudioUiLanguage;
}) {
  if (groups.length === 0) return null;
  return (
    <div className="x-studio-activity-list relative grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 pl-6 text-[#838383] before:absolute before:inset-y-3 before:left-[7px] before:w-0.5 before:bg-[repeating-linear-gradient(#efefed_0_3px,transparent_3px_5px)] max-[640px]:pl-5 max-[640px]:before:left-[3px]" role="list" aria-label={responseLanguage === "zh" ? "执行记录" : "Build activity"}>
      {groups.map((group) => (
        <StudioWorkGroup key={group.id} group={group} onOpenCode={onOpenCode} responseLanguage={responseLanguage} />
      ))}
    </div>
  );
}
