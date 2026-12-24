"use client";

interface CodePanelProps {
  filename: string;
  language?: "markdown" | "html" | "tsx" | "json";
  content: string | null;
  loading?: boolean;
  /** Show download button (default true). Kept for caller compat; no longer rendered. */
  downloadable?: boolean;
  /** Show copy button (default true). Kept for caller compat; no longer rendered. */
  copyable?: boolean;
  /** Show the internal filename header row (default true). */
  showHeader?: boolean;
}

export function CodePanel({ filename, language = "markdown", content, loading = false, showHeader = true }: CodePanelProps) {
  void language;
  const showSkeleton = loading && !content;
  const segments = filename.split("/").filter(Boolean);
  const trailing = segments.pop() ?? filename;
  const leading = segments;

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        overflow: "hidden",
        background: "var(--bg-surface)",
      }}
    >
      {showHeader && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "10px 18px",
            borderBottom: "1px solid var(--border-color)",
            background: "var(--bg-surface)",
            flexShrink: 0,
          }}
        >
          <span
            aria-label={`Source file: ${filename}`}
            title={filename}
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: 12.5,
              color: "var(--text-secondary)",
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {leading.map((seg, i) => (
              <span key={`${seg}-${i}`}>
                {seg}
                <span style={{ color: "var(--text-tertiary)", margin: "0 6px" }}>/</span>
              </span>
            ))}
            <span style={{ color: "var(--text-primary)", fontWeight: 600 }}>{trailing}</span>
          </span>
        </div>
      )}
      {showSkeleton ? (
        <CodeSkeleton />
      ) : (
        <pre
          style={{
            margin: 0,
            padding: "16px 18px",
            fontFamily: "var(--font-mono)",
            fontSize: 13,
            lineHeight: 1.65,
            color: "var(--text-primary)",
            background: "var(--bg-surface)",
            flex: 1,
            minHeight: 0,
            height: "100%",
            overflow: "auto",
            overscrollBehavior: "contain",
            whiteSpace: "pre",
          }}
        >
          {content ?? ""}
        </pre>
      )}
    </div>
  );
}

function CodeSkeleton() {
  const lines = ["92%", "60%", "78%", "40%", "85%", "55%", "70%", "48%", "88%", "62%", "75%", "42%"];
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflow: "hidden",
        padding: "18px 24px",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      {lines.map((w, i) => (
        <div
          key={i}
          style={{
            height: 12,
            width: w,
            borderRadius: 4,
            background: "var(--bg-subtle, rgba(28,25,23,0.06))",
            animation: "x-skeleton-shimmer 1.4s ease-in-out infinite",
            animationDelay: `${i * 60}ms`,
          }}
        />
      ))}
    </div>
  );
}
