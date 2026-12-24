import { MentionText } from "@/components/shared/MentionInput";
import { useMemo, useState } from "react";

const USER_BUBBLE_COLLAPSE_LINE_LIMIT = 20;

export function UserMessageBubble({ content }: { content: string }) {
  const lines = useMemo(() => content.split("\n"), [content]);
  const shouldCollapse = lines.length > USER_BUBBLE_COLLAPSE_LINE_LIMIT;
  const [expanded, setExpanded] = useState(false);
  const displayedContent = useMemo(() => {
    if (!shouldCollapse || expanded) return content;
    return lines.slice(0, USER_BUBBLE_COLLAPSE_LINE_LIMIT).join("\n");
  }, [content, expanded, lines, shouldCollapse]);
  const hiddenLineCount = shouldCollapse ? lines.length - USER_BUBBLE_COLLAPSE_LINE_LIMIT : 0;
  return (
    <>
      <div
        className="[&_.oa-mention]:mr-1"
        style={{
          background: "#f1f1ef",
          borderRadius: 12,
          padding: "12px 15px",
          fontSize: 14,
          color: "#444442",
          lineHeight: "23px",
          letterSpacing: "-0.01em",
          textWrap: "pretty",
          userSelect: "text",
          WebkitUserSelect: "text",
          cursor: "text",
          width: "fit-content",
          maxWidth: "100%",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          overflowWrap: "anywhere",
          position: "relative",
        }}
      >
        <MentionText text={displayedContent} />
        {shouldCollapse && !expanded ? <span style={{ opacity: 0.75 }}>{"\n"}…</span> : null}
        {shouldCollapse ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            style={{
              display: "block",
              marginTop: 6,
              padding: "2px 8px",
              border: "1px solid var(--border-default)",
              borderRadius: 999,
              background: "var(--bg-surface)",
              color: "var(--text-secondary)",
              fontSize: 11.5,
              fontWeight: 600,
              letterSpacing: "-0.01em",
              cursor: "pointer",
              fontFamily: "inherit",
            }}
          >
            {expanded ? "Collapse" : `Show ${hiddenLineCount} more ${hiddenLineCount === 1 ? "line" : "lines"}`}
          </button>
        ) : null}
      </div>
    </>
  );
}
