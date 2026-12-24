import React from "react";
import { Sheet } from "@/components/ui";

export type OpenFile = { name: string; content: string; lang: string };

export function CodeSheet({ file, onClose }: { file: OpenFile | null; onClose: () => void }) {
  const [copied, setCopied] = React.useState(false);
  const handleCopy = async () => {
    if (!file) return;
    try {
      await navigator.clipboard.writeText(file.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* ignore */
    }
  };
  const lines = React.useMemo(() => file?.content.split("\n") ?? [], [file?.content]);

  return (
    <Sheet
      open={!!file}
      onClose={onClose}
      side="right"
      padded={false}
      width={Math.min(820, typeof window !== "undefined" ? window.innerWidth - 80 : 820)}
      title={
        file ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 13,
                fontWeight: 600,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {file.name}
            </span>
            <span
              style={{
                fontSize: 11.5,
                color: "var(--text-tertiary)",
                fontFeatureSettings: '"tnum" 1',
              }}
            >
              {lines.length} lines
            </span>
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy content"
              style={{
                marginLeft: "auto",
                padding: "3px 10px",
                borderRadius: "var(--radius-sm)",
                background: "transparent",
                border: "1px solid var(--border-color)",
                fontSize: 11.5,
                fontWeight: 500,
                color: copied ? "var(--success)" : "var(--text-secondary)",
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        ) : null
      }
    >
      {file && (
        <div
          style={{
            height: "100%",
            background: "var(--bg-page)",
            overflow: "auto",
            fontSize: 12.5,
            fontFamily: "var(--font-mono, ui-monospace, monospace)",
            lineHeight: 1.65,
          }}
        >
          <pre style={{ margin: 0, padding: "16px 0" }}>
            {lines.map((line, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  gap: 14,
                  padding: "0 20px",
                  minHeight: "1.65em",
                }}
              >
                <span
                  style={{
                    flexShrink: 0,
                    width: 32,
                    textAlign: "right",
                    color: "var(--text-tertiary)",
                    userSelect: "none",
                    fontFeatureSettings: '"tnum" 1',
                  }}
                >
                  {i + 1}
                </span>
                <code
                  style={{
                    flex: 1,
                    minWidth: 0,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    overflowWrap: "anywhere",
                    color: "var(--text-primary)",
                  }}
                >
                  {line || "\u00A0"}
                </code>
              </div>
            ))}
          </pre>
        </div>
      )}
    </Sheet>
  );
}
