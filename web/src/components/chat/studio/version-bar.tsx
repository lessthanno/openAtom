"use client";
import { useAppResource } from "@/lib/useAppResource";
import { versionLabel, type AppVersion } from "@/lib/version-timeline";
import type { VersionControls } from "./version-controls";
import { CodePanel } from "../CodePanel";
import { GroupedFileTree } from "./GroupedFileTree";
import { detectLang } from "./FilePreviewSheet";

export function VersionBar({ controls: c }: { controls: VersionControls }) {
  if (!c.viewing) return null;
  return (
    <div className="oa-archive-bar">
      <button onClick={() => c.select()}>← Back to latest</button>
      <button onClick={() => c.setHistory(true)}>Viewing {versionLabel(c.viewing)} ⌄</button>
    </div>
  );
}

type CodeArchive = { files: { path: string; content: string }[]; truncated: boolean };
export function VersionCode({ controls, version }: { controls: VersionControls; version: AppVersion }) {
  const { data, failed, reload } = useAppResource<CodeArchive>(
    "/api/app/" + encodeURIComponent(controls.sid) + "/versions/" + encodeURIComponent(version.id) + "/code",
    version.id
  );
  const { archivePath: path, setArchivePath: setPath } = controls;
  if (failed)
    return (
      <p className="oa-code-note" role="alert">
        Could not load this version. <button onClick={reload}>Retry</button>
      </p>
    );
  if (!data)
    return (
      <p className="oa-code-note" role="status">
        Loading source…
      </p>
    );
  if (!data.files.length) return <p className="oa-code-note">No source files available for this version.</p>;
  const requested = data.files.find((f) => f.path === path);
  const file =
    requested ??
    data.files.find((f) => f.path === "frontend/src/App.tsx") ??
    data.files.find((f) => f.path === "app/page.tsx") ??
    data.files[0];
  return (
    <>
      {path && !requested && <p className="oa-code-note">This file is unavailable in this version. Showing {file.path}.</p>}
      {data.truncated && <p className="oa-code-note">Some files were omitted from the preview.</p>}
      <select className="oa-code-path" aria-label="Source file" value={file.path} onChange={(e) => setPath(e.target.value)}>
        {data.files.map((f) => (
          <option key={f.path}>{f.path}</option>
        ))}
      </select>
      <div className="oa-source">
        <aside>
          <GroupedFileTree files={data.files.map((f) => ({ path: f.path, size: f.content.length }))} selected={file.path} onSelect={setPath} />
        </aside>
        <div>
          <CodePanel filename={file.path} language={detectLang(file.path)} content={file.content} loading={false} />
        </div>
      </div>
    </>
  );
}
