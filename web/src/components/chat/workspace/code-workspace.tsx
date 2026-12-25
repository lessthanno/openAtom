"use client";
import "./code/workspace.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Check, Copy, Download, FileCode, FileDiff, PanelLeft, Search, Terminal, X } from "lucide-react";
import { apiFetch } from "@/lib/apiUrl";
import type { StudioController } from "./use-studio-controller";
import { type CodeTarget, diffTabCounts, searchLocation, tabKey } from "./code-target";
import { useSource } from "./code/use-source";

const SourceEditor = dynamic(() => import("./code/source-editor"), { ssr: false });
const FileTree = dynamic(() => import("./code/file-tree").then((m) => m.FileTree), { ssr: false });
const label = (t: CodeTarget) =>
  t.mode === "terminal" ? "Terminal" : t.mode === "search" ? "Search" : t.path.split("/").pop();
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function LogView({ target, open }: { target: CodeTarget; open: (t: CodeTarget) => void }) {
  return (
    <div className="oa-log" role="region" aria-label={label(target)}>
      <strong>
        {target.mode === "terminal" ? "$ " : ""}
        {target.command || label(target)}
      </strong>
      {(target.output || "No output was recorded for this step.").split("\n").map((row, i) => {
        const match = target.mode === "search" && searchLocation(row);
        return match ? (
          <button key={i} onClick={() => open({ mode: "read", turnId: target.turnId, live: target.live, ...match })}>
            {row}
          </button>
        ) : (
          <div key={i}>{row || " "}</div>
        );
      })}
    </div>
  );
}
export function CodeWorkspace({ studio }: { studio: StudioController }) {
  const {
    codeTabs: tabs,
    activeCodeKey: key,
    openCode,
    closeCodeTab,
    codeSelected,
    setCodeSelected,
    codeFiles,
    sid,
  } = studio;
  const current = tabs.find((t) => tabKey(t) === key);
  const { value, error, retry } = useSource(studio, current);
  const panel = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(true);
  const [pinned, pin] = useState(true);
  const [overlay, setOverlay] = useState(false);
  const files = compact ? overlay : pinned;
  const show = compact ? setOverlay : pin;
  const turns = [...new Set(studio.displayHistory.map(message => message.turnId).filter(Boolean))];
  useLayoutEffect(() => {
    const node = panel.current!;
    const resize = (width: number) => {
      setCompact(width <= 600);
      if (width > 600) setOverlay(false);
    };
    resize(node.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [busy, setBusy] = useState(false);
  const [notice, tell] = useState("");
  const [copied, mark] = useState(false);
  const [counts, count] = useState<Record<string, [number, number]>>({});
  const active = useRef<HTMLDivElement>(null);
  const paths = useMemo(
    () =>
      codeFiles
        .map((f) => f.path)
        .filter((p) => !/(^|\/)(?:SKILL\.md|CLAUDE\.md|\.env(?:\..*)?|\.atoms-delivery\.json)$/i.test(p)),
    [codeFiles],
  );
  const isLog = current?.mode === "terminal" || current?.mode === "search";
  const text = isLog ? [current.command, current.output].filter(Boolean).join("\n") : value?.copied;
  function select(path: string) {
    setOverlay(false);
    setCodeSelected(path);
    openCode({ mode: "read", path, live: true });
  }
  function exit() {
    studio.setH5Sheet(null);
    studio.setActiveTab("preview");
    if (matchMedia("(max-width:641px)").matches) studio.setChatOpen(false);
  }
  useLayoutEffect(() => {
    if (!tabs.length && paths.length) select(codeSelected && paths.includes(codeSelected) ? codeSelected : paths[0]);
  }, [paths, codeSelected, tabs.length]);
  useLayoutEffect(() => {
    if (current?.live && !current.turnId && !isLog) setCodeSelected(current.path);
    active.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
    setOverlay(false);
    mark(false);
    tell("");
  }, [current]);
  useEffect(() => {
    if (copied) {
      const id = setTimeout(() => mark(false), 1500);
      return () => clearTimeout(id);
    }
  }, [copied]);
  async function exportSource() {
    if (!sid || busy) return;
    tell("");
    setBusy(true);
    try {
      const r = await apiFetch("/api/app/" + encodeURIComponent(sid) + "/export", { cache: "no-store" });
      if (!r.ok) throw Error();
      download(await r.blob(), "app-source.tar.gz");
    } catch {
      tell("Could not export the latest saved project.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div ref={panel} className="oa-code" data-files={files} aria-label="Code workspace">
      {files && (
        <FileTree
          paths={paths}
          selected={current?.path}
          choose={select}
          hide={() => show(false)}
          download={exportSource}
          busy={busy}
        />
      )}
      <section className="oa-editor">
        <header>
          {!files && (
            <button title="Show files" aria-label="Show files" onClick={() => show(true)}>
              <PanelLeft />
            </button>
          )}
          <div className="oa-code-tabs" role="tablist" aria-label="Open files">
            {tabs.map((t) => {
              const k = tabKey(t),
                selected = k === key;
              const duplicate = tabs.some(other => other.turnId !== t.turnId && other.path === t.path && other.mode === t.mode);
              const turn = t.turnId ? turns.indexOf(t.turnId) + 1 : 0;
              const suffix = turn ? "Turn " + turn : t.live ? "Current" : "Saved";
              const Icon =
                t.mode === "terminal" ? Terminal : t.mode === "search" ? Search : t.mode === "diff" ? FileDiff : FileCode;
              const [add, del] = diffTabCounts(t, studio.displayHistory, counts[k]);
              return (
                <div className="oa-file-tab" data-selected={selected} key={k} ref={selected ? active : null}>
                  <button
                    role="tab"
                    aria-selected={selected}
                    title={[t.path || t.command, suffix].filter(Boolean).join(" · ")}
                    onClick={() => openCode(t)}
                  >
                    <Icon />
                    <span>{label(t)}</span>
                    {duplicate && <small>{suffix}</small>}
                    {t.mode === "diff" && add != null && del != null && (
                      <>
                        <b>+{add}</b>
                        <i>−{del}</i>
                      </>
                    )}
                  </button>
                  <button
                    aria-label={"Close " + label(t)}
                    onClick={() => {
                      closeCodeTab(k);
                      if (tabs.length === 1) exit();
                    }}
                  >
                    <X />
                  </button>
                </div>
              );
            })}
          </div>
          <button
            disabled={text === undefined}
            title="Copy"
            aria-label="Copy"
            onClick={() =>
              navigator.clipboard.writeText(text ?? "").then(
                () => mark(true),
                () => tell("Clipboard unavailable."),
              )
            }
          >
            {copied ? <Check /> : <Copy />}
          </button>
          <button
            disabled={text === undefined}
            title="Download file"
            aria-label="Download file"
            onClick={() =>
              download(new Blob([text ?? ""], { type: "text/plain" }), current && !isLog ? label(current)! : "output.txt")
            }
          >
            <Download />
          </button>
          <span className="oa-rule" />
          <button title="Close code" aria-label="Close code" onClick={exit}>
            <X />
          </button>
        </header>
        {notice && (
          <div role="alert" className="oa-source-info">
            {notice}
          </div>
        )}
        {value?.note && <div className="oa-source-info">{value.note}</div>}
        {current && isLog ? (
          <LogView target={current} open={openCode} />
        ) : error ? (
          <div className="oa-code-note">
            {error} <button onClick={retry}>Retry</button>
          </div>
        ) : value && current ? (
          <div className="oa-monaco">
            <SourceEditor
              key={key + ":" + current.line}
              path={current.path}
              line={current.line}
              whole={value.whole}
              text={value.whole ? value.copied : value.text}
              before={value.before}
              onCounts={(a, d) => count((prev) => ({ ...prev, [key]: [a, d] }))}
            />
          </div>
        ) : (
          <div className="oa-code-note">{current ? "Opening file…" : "Select a project file"}</div>
        )}
      </section>
    </div>
  );
}
