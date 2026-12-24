import { useEffect, useMemo, useRef, useState } from "react";
import { Tree, type TreeApi, type NodeRendererProps } from "react-arborist";
import { ChevronDown, ChevronRight, File, FileCode2, FileJson, FileText, Search, PanelLeft, Download } from "lucide-react";

type Entry = { id: string; name: string; children?: Entry[] };
export function directory(paths: string[]) {
  const roots: Entry[] = [];
  const seen = new Map<string, Entry>();
  for (const path of paths) {
    let list = roots;
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const id = parts.slice(0, i + 1).join("/");
      let item = seen.get(id);
      if (!item) {
        item = { id, name: parts[i], children: i + 1 < parts.length ? [] : undefined };
        seen.set(id, item);
        list.push(item);
      }
      list = item.children || [];
    }
  }
  const sort = (nodes: Entry[]) => {
    nodes.sort((a, b) => Number(Boolean(b.children)) - Number(Boolean(a.children)) || a.name.localeCompare(b.name));
    for (const node of nodes) if (node.children) sort(node.children);
  };
  sort(roots);
  return roots;
}
function Row({ node, style }: NodeRendererProps<Entry>) {
  const Icon = node.isInternal
    ? node.isOpen
      ? ChevronDown
      : ChevronRight
    : /\.json$/.test(node.id)
      ? FileJson
      : /\.[cm]?[jt]sx?$/.test(node.id)
        ? FileCode2
        : /\.md$/.test(node.id)
          ? FileText
          : File;
  return (
    <div
      style={style}
      title={node.id}
      data-selected={node.isSelected}
      className="oa-tree-item"
      onClick={(e) => {
        e.stopPropagation();
        if (node.isInternal) node.toggle();
        else node.activate();
      }}
    >
      <Icon size={15} strokeWidth={1.65} />
      <span>{node.data.name}</span>
    </div>
  );
}

export function FileTree({
  paths,
  selected,
  choose,
  hide,
  download,
  busy,
}: {
  paths: string[];
  selected?: string;
  choose: (path: string) => void;
  hide: () => void;
  download: () => void;
  busy: boolean;
}) {
  const tree = useRef<TreeApi<Entry>>(null);
  const box = useRef<HTMLDivElement>(null);
  const [height, resize] = useState(300);
  const [query, filter] = useState("");
  const data = useMemo(() => directory(paths), [paths]);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => resize(Math.max(1, entry.contentRect.height)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (selected && paths.includes(selected)) {
      tree.current?.openParents(selected);
      void tree.current?.scrollTo(selected, "smart");
    }
  }, [selected, paths]);
  useEffect(() => filter(""), [selected]);
  return (
    <aside aria-label="Project files" className="oa-file-tree">
      <div className="oa-tree-top">
        <button title="Hide files" aria-label="Hide files" onClick={hide}>
          <PanelLeft />
        </button>
        <label>
          <Search size={14} />
          <input
            aria-label="Search files"
            type="search"
            placeholder="Search"
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
        </label>
      </div>
      <div className="oa-tree-scroll" ref={box}>
        <Tree<Entry>
          ref={tree}
          width="100%"
          height={height}
          data={data}
          rowHeight={29}
          indent={18}
          paddingTop={3}
          selection={selected}
          openByDefault={false}
          disableDrag
          disableDrop
          disableEdit
          disableMultiSelection
          searchTerm={query}
          searchMatch={(node, q) => node.id.toLowerCase().includes(q.toLowerCase())}
          onActivate={(node) => (node.isInternal ? node.toggle() : choose(node.id))}
        >
          {Row}
        </Tree>
        {(!paths.length || !paths.some((p) => p.toLowerCase().includes(query.toLowerCase()))) && (
          <p className="oa-code-note">{query ? "No matching files" : "No files available"}</p>
        )}
      </div>
      <button className="oa-export" disabled={busy || !paths.length} onClick={download}>
        <Download />
        {busy ? "Exporting…" : "Export project"}
      </button>
    </aside>
  );
}
