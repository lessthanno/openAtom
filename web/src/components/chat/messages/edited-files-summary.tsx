import type { CodeTarget } from "@/components/chat/workspace/code-target";
import { messageFilePath } from "./message-content";
import { useMemo, useState } from "react";
import type { ChatMessage } from "@/lib/types";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

const EDITED_FILES_INITIAL_LIMIT = 3;

export function EditedFilesSummary({ files, onOpenCode, language = "en" }: {
  files: NonNullable<ChatMessage["files"]>;
  onOpenCode?: (target: CodeTarget) => void;
  language?: StudioUiLanguage;
}) {
  const [expanded, setExpanded] = useState(false);
  const uniqueFiles = useMemo(() => {
    const byPath = new Map<string, NonNullable<ChatMessage["files"]>[number]>();
    for (const file of files) {
      const path = messageFilePath(file.path);
      if (!path) continue;
      const previous = byPath.get(path);
      byPath.set(path, {
        ...previous,
        ...file,
        path,
        additions: file.additions ?? previous?.additions,
        deletions: file.deletions ?? previous?.deletions,
      });
    }
    return [...byPath.values()];
  }, [files]);

  if (uniqueFiles.length === 0) return null;

  const visibleFiles = expanded ? uniqueFiles : uniqueFiles.slice(0, EDITED_FILES_INITIAL_LIMIT);
  const hiddenCount = Math.max(0, uniqueFiles.length - EDITED_FILES_INITIAL_LIMIT);
  const additions = uniqueFiles.reduce((total, file) => total + (file.additions ?? 0), 0);
  const deletions = uniqueFiles.reduce((total, file) => total + (file.deletions ?? 0), 0);
  const hasStatistics = uniqueFiles.some((file) => file.additions !== undefined || file.deletions !== undefined);
  const zh = language === "zh";
  const heading = zh ? `已修改 ${uniqueFiles.length} 个文件` : `Edited ${uniqueFiles.length} ${uniqueFiles.length === 1 ? "file" : "files"}`;
  const stats = (added = 0, removed = 0) => zh ? `新增 ${added} 行，删除 ${removed} 行` : `${added} additions, ${removed} deletions`;

  return (
    <section className="x-edited-files mt-4 mb-2 w-full overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]" aria-label={heading}>
      <header className="x-edited-files-header flex min-h-16 items-center gap-3 border-b border-[var(--border-default)] px-3.5 py-3">
        <span className="x-edited-files-icon grid size-10 shrink-0 place-items-center rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text-secondary)] [&_svg]:size-5" aria-hidden="true">
          <svg viewBox="0 0 20 20" fill="none">
            <rect x="4.25" y="2.75" width="11.5" height="14.5" rx="2.25" stroke="currentColor" strokeWidth="1.5" />
            <path d="M7 6.5h6M7 10h6M7 13.5h3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </span>
        <span className="x-edited-files-heading flex min-w-0 flex-col gap-[3px] text-[13.5px] leading-[1.35] text-[var(--text-primary)]">
          <strong className="font-[650]">
            {heading}
          </strong>
          {hasStatistics && (
            <span className="x-edited-files-total inline-flex gap-1.5 font-mono text-xs tabular-nums" aria-label={stats(additions, deletions)}>
              <span className="is-addition text-[#16833d]">+{additions}</span>
              <span className="is-deletion text-[#c9342f]">-{deletions}</span>
            </span>
          )}
        </span>
      </header>

      <div className="x-edited-files-list flex flex-col px-1.5 pt-1 pb-1.5">
        {visibleFiles.map((file) => {
          const clickable = Boolean(onOpenCode);
          return (
            <button
              key={file.path}
              type="button"
              className="x-edited-files-row grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 rounded-lg px-3 py-2 text-left text-[var(--text-primary)] enabled:cursor-pointer enabled:hover:bg-[var(--bg-subtle)] disabled:cursor-default"
              onClick={() => onOpenCode?.({ mode: "diff", path: file.path, additions: file.additions, deletions: file.deletions })}
              disabled={!clickable}
              title={clickable ? `${zh ? "打开" : "Open"} ${file.path}` : file.path}
            >
              <span className="x-edited-files-path min-w-0 truncate text-left text-sm leading-[1.35]" dir="rtl" title={file.path}>
                <bdi dir="ltr">{file.path}</bdi>
              </span>
              {(file.additions !== undefined || file.deletions !== undefined) && (
                <span className="x-edited-files-stats inline-flex shrink-0 gap-1.5 font-mono text-[11.5px] tabular-nums" aria-label={stats(file.additions, file.deletions)}>
                  <span className="is-addition text-[#16833d]">+{file.additions ?? 0}</span>
                  <span className="is-deletion text-[#c9342f]">-{file.deletions ?? 0}</span>
                </span>
              )}
              {clickable && <span className="x-edited-files-open mr-0.5 size-[7px] -rotate-45 border-r-[1.5px] border-b-[1.5px] border-current text-[var(--text-tertiary)]" aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <button type="button" className="x-edited-files-more flex min-h-[42px] w-full items-center gap-2.5 border-t border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-[9px] text-left text-[12.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
          {zh ? expanded ? "收起文件" : `再显示 ${hiddenCount} 个文件`
            : expanded ? "Hide files" : `Show ${hiddenCount} more ${hiddenCount === 1 ? "file" : "files"}`}
          <span className={`x-edited-files-more-chevron size-[7px] border-r-[1.5px] border-b-[1.5px] border-current ${expanded ? "is-open -translate-x-px -translate-y-px -rotate-[135deg]" : "translate-y-[-1px] rotate-45"}`} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
