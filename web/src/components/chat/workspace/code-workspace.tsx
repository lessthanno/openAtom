import { CodePanel } from "../CodePanel";
import { GroupedFileTree } from "../studio/GroupedFileTree";
import { detectLang } from "../studio/FilePreviewSheet";
import { type StudioController } from "./use-studio-controller";

export function CodeWorkspace({ studio }: { studio: StudioController }) {
  const { builtAgent, h5Sheet, setH5Sheet, isRestoring, runtimeSid, codeFiles, codeSelected, setCodeSelected, codeContent, postInFlight } = studio;

  return (
    <div
      className={`${h5Sheet === "code" ? "studio-h5-sheet absolute inset-0 z-[28] flex animate-[studio-h5-sheet-in_220ms_cubic-bezier(0.22,1,0.36,1)_both] flex-col bg-[var(--bg-surface)] " : ""}studio-code-workspace flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-surface)] ${h5Sheet === "code" ? "flex-col" : "flex-row"} ${codeSelected ? "is-file-open" : ""}`}
      role={h5Sheet === "code" ? "dialog" : undefined}
      aria-modal={h5Sheet === "code" ? true : undefined}
      aria-label={h5Sheet === "code" ? "Code" : undefined}
    >
      {h5Sheet === "code" ? (
        <div className="studio-h5-sheet-bar flex h-12 shrink-0 items-center gap-2.5 border-b border-[var(--border-color)] px-3">
          <button type="button" className="studio-h5-sheet-close size-8 rounded-lg text-lg leading-none text-[var(--text-primary)]" aria-label="Close" onClick={() => setH5Sheet(null)}>
            ←
          </button>
          <strong>Code</strong>
        </div>
      ) : null}
      {h5Sheet === "code" ? (
        <div className="studio-h5-sheet-body flex min-h-0 flex-1 overflow-hidden">
          {!runtimeSid ? (
            <div
              className="studio-code-empty-state"
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--text-tertiary)",
              }}
            >
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 28, marginBottom: 8, opacity: 0.4 }}>{"</>"}</div>
                <div style={{ fontSize: 13 }}>
                  {isRestoring || postInFlight
                    ? "Restoring from the latest snapshot…"
                    : builtAgent?.id
                      ? "Opening source…"
                      : "No code generated yet. Describe the request in chat."}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className={codeSelected ? "max-[640px]:hidden" : "contents"}>
                <GroupedFileTree files={codeFiles} selected={codeSelected} onSelect={setCodeSelected} />
              </div>
              {codeSelected ? (
                <div className="studio-code-file-viewer flex min-w-0 flex-1 flex-col max-[640px]:w-full">
                  <button type="button" className="studio-code-files-back hidden min-h-11 border-b border-[var(--border-color)] bg-[var(--bg-surface)] px-3.5 text-left text-[13px] font-semibold text-[var(--text-primary)] max-[640px]:block" onClick={() => setCodeSelected(null)}>
                    ← Files
                  </button>
                  <CodePanel filename={codeSelected} language={detectLang(codeSelected)} content={codeContent} loading={codeContent === null} />
                </div>
              ) : (
                <div
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "var(--text-tertiary)",
                    fontSize: 13,
                  }}
                >
                  Select a file to view source
                </div>
              )}
            </>
          )}
        </div>
      ) : !runtimeSid ? (
        <div
          className="studio-code-empty-state"
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-tertiary)",
          }}
        >
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 28, marginBottom: 8, opacity: 0.4 }}>{"</>"}</div>
            <div style={{ fontSize: 13 }}>
              {isRestoring || postInFlight
                ? "Restoring from the latest snapshot…"
                : builtAgent?.id
                  ? "Opening source…"
                  : "No code generated yet. Describe the request in chat."}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className={codeSelected ? "max-[640px]:hidden" : "contents"}>
            <GroupedFileTree files={codeFiles} selected={codeSelected} onSelect={setCodeSelected} />
          </div>
          {codeSelected ? (
            <div className="studio-code-file-viewer flex min-w-0 flex-1 flex-col max-[640px]:w-full">
              <button type="button" className="studio-code-files-back hidden min-h-11 border-b border-[var(--border-color)] bg-[var(--bg-surface)] px-3.5 text-left text-[13px] font-semibold text-[var(--text-primary)] max-[640px]:block" onClick={() => setCodeSelected(null)}>
                ← Files
              </button>
              <CodePanel filename={codeSelected} language={detectLang(codeSelected)} content={codeContent} loading={codeContent === null} />
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--text-tertiary)] max-[640px]:hidden">
              Select a file to view source
            </div>
          )}
        </>
      )}
    </div>
  );
}
