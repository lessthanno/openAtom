"use client";

import { sourceLineCount } from "./use-source";
import Editor, { DiffEditor, loader, type Monaco } from "@monaco-editor/react";
import type { editor } from "monaco-editor";

// The wrapper defaults to a CDN. Configure it before mounting either viewer.
loader.config({ paths: { vs: "/monaco/vs" } });

const options: editor.IStandaloneEditorConstructionOptions = {
  readOnly: true,
  domReadOnly: true,
  automaticLayout: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  padding: { top: 7, bottom: 15 },
  wordWrap: "on",
  renderLineHighlight: "none",
  fontSize: 13,
  lineHeight: 22,
  lineNumbersMinChars: 3,
  folding: false,
  guides: { indentation: true },
  tabSize: 2,
  contextmenu: false,
  links: false,
  fontFamily: "'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
};

function theme(monaco: Monaco) {
  monaco.editor.defineTheme("openAtom", {
    base: "vs",
    inherit: true,
    colors: {
      "editor.background": "#FFFFFF",
      "editorLineNumber.foreground": "#99A6B5",
      "diffEditor.insertedLineBackground": "#eaf6df",
      "diffEditor.removedLineBackground": "#ffe1df",
      "diffEditor.insertedTextBackground": "#ace7a955",
      "diffEditor.removedTextBackground": "#ff9e9966",
    },
    rules: [
      { token: "keyword", foreground: "8949c6" },
      { token: "string", foreground: "628c26" },
      { token: "identifier", foreground: "416888" },
      { token: "tag", foreground: "067f96" },
    ],
  });
}
const languages: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  md: "markdown",
  json: "json",
  html: "html",
  css: "css",
  svg: "xml",
  sql: "sql",
  py: "python",
  yaml: "yaml",
  yml: "yaml",
};

export default function SourceEditor({
  path,
  line,
  before,
  whole,
  text,
  onCounts,
}: {
  path: string;
  line?: number;
  before?: string;
  whole?: "added" | "deleted";
  text: string;
  onCounts: (added: number, deleted: number) => void;
}) {
  const language = languages[path.split(".").pop()?.toLowerCase() || ""] || "plaintext";
  const shared = {
    theme: "openAtom",
    beforeMount: theme,
    language,
    loading: <span className="oa-code-note">Opening editor…</span>,
  };
  return before === undefined || whole ? (
    <Editor
      {...shared}
      value={text}
      options={options}
      onMount={(instance) => {
        if (whole) {
          const lines = sourceLineCount(text);
          onCounts(whole === "added" ? lines : 0, whole === "deleted" ? lines : 0);
          if (lines) instance.createDecorationsCollection([{
            range: { startLineNumber: 1, startColumn: 1, endLineNumber: lines, endColumn: 1 },
            options: { isWholeLine: true, className: "oa-line-" + whole },
          }]);
        } else if (line) {
          instance.setPosition({ lineNumber: line, column: 1 });
          instance.revealLineInCenter(line);
        }
      }}
    />
  ) : (
    <DiffEditor
      {...shared}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      original={before}
      modified={text}
      options={{
        ...options,
        renderSideBySide: false,
        compactMode: true,
        originalEditable: false,
        ignoreTrimWhitespace: false,
        renderOverviewRuler: true,
        diffWordWrap: "on",
        renderIndicators: true,
      }}
      onMount={(instance) => {
        // Dispose the two private models only after Monaco detaches the diff view.
        const pair = instance.getModel();
        instance.onDidDispose(() => queueMicrotask(() => {
          pair?.original.dispose();
          pair?.modified.dispose();
        }));
        let revealed = false;
        const ready = () => {
          const changes = instance.getLineChanges();
          if (!changes?.length || revealed) return;
          revealed = true;
          let added = 0,
            removed = 0;
          for (const c of changes) {
            if (c.modifiedEndLineNumber) added += c.modifiedEndLineNumber - c.modifiedStartLineNumber + 1;
            if (c.originalEndLineNumber) removed += c.originalEndLineNumber - c.originalStartLineNumber + 1;
          }
          onCounts(added, removed);
          instance.getModifiedEditor().revealLineInCenter(Math.max(1, changes[0].modifiedStartLineNumber));
        };
        instance.onDidUpdateDiff(ready);
        ready();
      }}
    />
  );
}
