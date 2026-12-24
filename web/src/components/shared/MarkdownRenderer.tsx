"use client";
import React from "react";
import { FilePreviewCard } from "@/components/ui";
import { PlannerPlanCard, parsePlannerPlanFile } from "@/components/chat/PlannerPlanCard";
import { type OpenFile, CodeSheet } from "./CodeSheet";

// Fenced code blocks usually become FilePreviewCard instead of inline <pre>.
// Planner/team JSON is intercepted earlier and rendered with PlannerPlanCard.
// Rule: structured file languages always, OR any language with > 20 lines.
// Short snippets (< 12 lines) stay inline so short examples don't collapse.

const STRUCTURED_LANGS = new Set(["yaml", "yml", "json", "toml", "ini", "env", "dotenv", "markdown", "md"]);

type RenderText = (text: string) => React.ReactNode;

function inline(text: string, renderText?: RenderText): React.ReactNode {
  return text.split(/(\*\*.*?\*\*|`.*?`|\*.*?\*)/g).map((p, i) => {
    if (p.startsWith("**") && p.endsWith("**"))
      return (
        <strong key={i} style={{ fontWeight: 600, color: "var(--text-primary)" }}>
          {p.slice(2, -2)}
        </strong>
      );
    if (p.startsWith("`") && p.endsWith("`"))
      return (
        <code
          key={i}
          style={{
            background: "color-mix(in srgb, var(--text-primary) 7%, transparent)",
            color: "var(--text-secondary)",
            border: "1px solid color-mix(in srgb, var(--text-primary) 9%, transparent)",
            padding: "1px 5px",
            borderRadius: 4,
            fontSize: "0.84em",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            overflowWrap: "anywhere",
            wordBreak: "break-word",
            whiteSpace: "break-spaces",
          }}
        >
          {p.slice(1, -1)}
        </code>
      );
    if (p.startsWith("*") && p.endsWith("*")) return <em key={i}>{p.slice(1, -1)}</em>;
    return renderText ? <React.Fragment key={i}>{renderText(p)}</React.Fragment> : p;
  });
}

function isMarkdownStructuralLine(line: string): boolean {
  if (line.startsWith("|") && line.includes("|", 1)) return true;
  if (line.startsWith("```")) return true;
  if (line.startsWith("# ") || line.startsWith("## ") || line.startsWith("### ")) return true;
  if (line.startsWith("- ") || line.startsWith("* ")) return true;
  if (/^\d+\. /.test(line)) return true;
  if (line.startsWith(">")) return true;
  if (line.startsWith("---")) return true;
  return false;
}

export function MarkdownRenderer({ content, suppressHorizontalRules = false, renderText }: { content: string; suppressHorizontalRules?: boolean; renderText?: RenderText }) {
  const [openFile, setOpenFile] = React.useState<OpenFile | null>(null);

  const lines = content.split("\n");
  const els: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const l = lines[i]!;
    // Table detection
    if (l.startsWith("|") && l.includes("|", 1)) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith("|")) {
        const row = lines[i]!.split("|")
          .slice(1, -1)
          .map((c) => c.trim());
        if (!row.every((c) => /^[-:]+$/.test(c))) rows.push(row);
        i++;
      }
      if (rows.length > 0) {
        const [header, ...body] = rows;
        els.push(
          <div
            key={`table-${i}`}
            style={{
              margin: "10px 0",
              overflowX: "auto",
              borderRadius: 8,
              border: "1px solid var(--border)",
            }}
          >
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              {header && (
                <thead>
                  <tr style={{ background: "var(--bg-subtle)" }}>
                    {header.map((h, j) => (
                      <th
                        key={j}
                        style={{
                          padding: "8px 12px",
                          textAlign: "left",
                          fontWeight: 600,
                          color: "var(--text-primary)",
                          borderBottom: "1px solid var(--border)",
                        }}
                      >
                        {inline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                {body.map((row, ri) => (
                  <tr
                    key={ri}
                    style={{
                      borderBottom: ri < body.length - 1 ? "1px solid var(--border-subtle)" : "none",
                    }}
                  >
                    {row.map((c, ci) => (
                      <td key={ci} style={{ padding: "8px 12px", color: "var(--text-secondary)" }}>
                        {inline(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      continue;
    }

    if (l.startsWith("```")) {
      const fence = l.slice(3).trim();
      const [rawLang, ...rest] = fence.split(/\s+/);
      const lang = (rawLang ?? "").toLowerCase();
      const providedName = rest.find((s) => s.includes("."));
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) {
        code.push(lines[i]!);
        i++;
      }
      const body = code.join("\n");
      const lineCount = code.length;
      const isStructured = STRUCTURED_LANGS.has(lang);
      const promote = isStructured || lineCount > 20;
      if (promote) {
        const ext = lang === "markdown" ? "md" : lang === "yml" ? "yaml" : lang === "dotenv" ? "env" : lang || "txt";
        const name = providedName ?? `snippet.${ext}`;
        const plannerPlan = lang === "json" ? parsePlannerPlanFile(body, name) : null;
        els.push(
          <div key={i} style={{ margin: "10px 0" }}>
            {plannerPlan ? (
              <PlannerPlanCard plan={plannerPlan} />
            ) : (
              <FilePreviewCard name={name} content={body} language={lang || undefined} onOpenSide={() => setOpenFile({ name, content: body, lang })} />
            )}
          </div>
        );
      } else {
        els.push(
          <div
            key={i}
            style={{
              margin: "10px 0",
              borderRadius: 10,
              overflow: "hidden",
              border: "1px solid var(--border)",
            }}
          >
            {lang && (
              <div
                style={{
                  padding: "4px 12px",
                  background: "var(--bg-subtle)",
                  fontSize: 11,
                  color: "var(--text-tertiary)",
                  fontFamily: "monospace",
                  borderBottom: "1px solid var(--border)",
                }}
              >
                {lang}
              </div>
            )}
            <pre
              style={{
                padding: "12px 16px",
                background: "var(--bg-page)",
                fontSize: 13,
                fontFamily: "monospace",
                color: "var(--text-primary)",
                overflowX: "auto",
                lineHeight: 1.6,
                margin: 0,
              }}
            >
              <code>{body}</code>
            </pre>
          </div>
        );
      }
      i++;
      continue;
    }
    if (l.startsWith("# "))
      els.push(
        <h2
          key={i}
          style={{
            fontSize: 18,
            fontWeight: 600,
            color: "var(--text-primary)",
            marginTop: 18,
            marginBottom: 8,
            lineHeight: 1.4,
            letterSpacing: "-0.02em",
          }}
        >
          {inline(l.slice(2))}
        </h2>
      );
    else if (l.startsWith("## "))
      els.push(
        <h3
          key={i}
          style={{
            fontSize: 15,
            fontWeight: 600,
            color: "var(--text-primary)",
            marginTop: 16,
            marginBottom: 6,
            lineHeight: 1.4,
            letterSpacing: "-0.02em",
          }}
        >
          {inline(l.slice(3))}
        </h3>
      );
    else if (l.startsWith("### "))
      els.push(
        <h4
          key={i}
          style={{
            fontSize: 14,
            fontWeight: 650,
            color: "var(--text-primary)",
            marginTop: 16,
            marginBottom: 6,
            lineHeight: 1.4,
            letterSpacing: "-0.02em",
          }}
        >
          {inline(l.slice(4))}
        </h4>
      );
    else if (l.startsWith("- ") || l.startsWith("* "))
      els.push(
        <div key={i} className="flex gap-2" style={{ padding: "3px 0" }}>
          <span style={{ color: "var(--accent)", flexShrink: 0, fontSize: 10, marginTop: 7 }}>●</span>
          <span style={{ fontSize: 14, lineHeight: 1.75, minWidth: 0, overflowWrap: "break-word" }}>{inline(l.slice(2))}</span>
        </div>
      );
    else if (/^\d+\. /.test(l)) {
      const m = l.match(/^(\d+)\. (.*)$/);
      if (m)
        els.push(
          <div key={i} className="flex gap-2" style={{ padding: "3px 0" }}>
            <span
              style={{
                color: "var(--accent)",
                fontWeight: 500,
                fontSize: 13,
                flexShrink: 0,
                minWidth: "1.2rem",
                marginTop: 1,
              }}
            >
              {m[1]}.
            </span>
            <span style={{ fontSize: 14, lineHeight: 1.75, minWidth: 0, overflowWrap: "break-word" }}>{inline(m[2]!)}</span>
          </div>
        );
    } else if (l.startsWith(">"))
      els.push(
        <div
          key={i}
          style={{
            borderLeft: "2px solid var(--accent-light)",
            paddingLeft: 12,
            margin: "10px 0",
            color: "var(--text-secondary)",
            fontStyle: "italic",
            fontSize: 14,
            lineHeight: 1.75,
          }}
        >
          {inline(l.slice(1).trim())}
        </div>
      );
    else if (l.startsWith("---")) {
      if (!suppressHorizontalRules) {
        els.push(<hr key={i} style={{ border: "none", borderTop: "1px solid var(--border)", margin: "14px 0" }} />);
      }
    } else if (l.trim() === "") {
      i++;
      continue;
    } else {
      const paragraph: string[] = [l];
      let next = i + 1;
      while (next < lines.length) {
        const upcoming = lines[next]!;
        if (!upcoming.trim() || isMarkdownStructuralLine(upcoming)) break;
        paragraph.push(upcoming);
        next += 1;
      }
      els.push(
        <p
          key={i}
          style={{
            fontSize: 14,
            lineHeight: 1.75,
            color: "var(--text-primary)",
            margin: "0 0 0.8em",
            overflowWrap: "break-word",
            textWrap: "pretty",
            whiteSpace: "pre-wrap",
          }}
        >
          {inline(paragraph.join("\n"), renderText)}
        </p>
      );
      i = next;
      continue;
    }
    i++;
  }
  return (
    <>
      <div className="x-md" style={{ userSelect: "text", WebkitUserSelect: "text", cursor: "text" }}>
        {els}
      </div>
      <CodeSheet file={openFile} onClose={() => setOpenFile(null)} />
    </>
  );
}
