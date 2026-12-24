"use client";

import { useState } from "react";

// ── File-group classifier (web mode) ─────────────────────
// Generated apps are a Vite frontend plus a Node API. The flat file list used
// to dump them all under one header, which hid the architecture. Group by path
// so the user sees frontend, backend, database, and config at a glance.
type FileGroup = "frontend" | "backend" | "database" | "config";

function classifyPath(path: string): FileGroup {
  const p = path.replace(/^\.\//, "").toLowerCase();
  // Engineer spec should stay highly visible in Code tab.
  if (p === "skill.md") {
    return "frontend";
  }

  // Database first — canonical db.ts / sql / migrations win over folder rules.
  if (
    p === "backend/src/db.ts" ||
    /^prisma\//.test(p) ||
    /\.prisma$/.test(p) ||
    /^(db|database)\//.test(p) ||
    /\.sql$/.test(p) ||
    /\/migrations?\//.test(p)
  ) {
    return "database";
  }

  // Backend — Node API under backend/.
  if (/^backend\//.test(p) || /^app\/api\//.test(p) || /^pages\/api\//.test(p) || /^server\//.test(p)) {
    return "backend";
  }

  // Frontend — Vite app plus legacy Next app folders.
  if (
    /^frontend\//.test(p) ||
    /^app\//.test(p) ||
    /^pages\//.test(p) ||
    /^components\//.test(p) ||
    /^hooks\//.test(p) ||
    /^styles\//.test(p) ||
    /^public\//.test(p) ||
    /\.(css|scss|sass)$/.test(p)
  ) {
    return "frontend";
  }

  // Everything else (package.json, next.config, tsconfig, Dockerfile, etc.)
  return "config";
}

const FILE_GROUP_ORDER: readonly FileGroup[] = ["frontend", "backend", "database", "config"];
const FILE_GROUP_META: Record<FileGroup, { label: string; dot: string }> = {
  frontend: { label: "Frontend", dot: "#60A5FA" },
  backend: { label: "Backend", dot: "#A78BFA" },
  database: { label: "Database", dot: "#34D399" },
  config: { label: "Config", dot: "#94A3B8" },
};

// ── GroupedFileTree ──────────────────────────────────────
// Groups harness's flat file list into frontend / backend / database / config
// buckets. Each group header is collapsible so a 100-file app doesn't
// overwhelm the 240px sidebar.
interface GroupedFile {
  path: string;
  size: number;
}

/**
 * Keep ordinary rows compact, but expose just enough parent path to make
 * equal basenames unambiguous. Next.js route handlers intentionally share the
 * name `route.ts`, so hiding every parent made distinct endpoints look like
 * accidental duplicate files.
 */
export function buildDistinctFileLabels(paths: string[]): Map<string, string> {
  const segmentsByPath = new Map(paths.map((path) => [path, path.split("/").filter(Boolean)]));
  const pathsByBasename = new Map<string, string[]>();

  for (const path of paths) {
    const segments = segmentsByPath.get(path) ?? [path];
    const basename = segments.at(-1) ?? path;
    pathsByBasename.set(basename, [...(pathsByBasename.get(basename) ?? []), path]);
  }

  const labels = new Map<string, string>();
  for (const [basename, matchingPaths] of pathsByBasename) {
    if (matchingPaths.length === 1) {
      labels.set(matchingPaths[0]!, basename);
      continue;
    }

    for (const path of matchingPaths) {
      const segments = segmentsByPath.get(path) ?? [path];
      let label = segments.join("/");
      for (let depth = 2; depth <= segments.length; depth += 1) {
        const suffix = segments.slice(-depth).join("/");
        const isDistinct = matchingPaths.every((otherPath) => {
          if (otherPath === path) return true;
          const otherSegments = segmentsByPath.get(otherPath) ?? [otherPath];
          return otherSegments.slice(-depth).join("/") !== suffix;
        });
        if (isDistinct) {
          label = suffix;
          break;
        }
      }
      labels.set(path, label);
    }
  }

  return labels;
}

export function GroupedFileTree({ files, selected, onSelect }: { files: GroupedFile[]; selected: string | null; onSelect: (path: string) => void }) {
  const [collapsed, setCollapsed] = useState<Record<FileGroup, boolean>>({
    frontend: false,
    backend: false,
    database: false,
    config: true, // Config starts collapsed — it's noise vs signal.
  });

  const grouped: Record<FileGroup, GroupedFile[]> = {
    frontend: [],
    backend: [],
    database: [],
    config: [],
  };
  for (const f of files) {
    grouped[classifyPath(f.path)].push(f);
  }
  for (const g of FILE_GROUP_ORDER) {
    grouped[g].sort((a, b) => a.path.localeCompare(b.path));
  }
  const labelByPath = buildDistinctFileLabels(files.map((file) => file.path));

  return (
    <div
      className="studio-code-file-tree w-[260px] shrink-0 overflow-y-auto border-r border-[var(--border-color)] bg-[var(--bg-subtle)] px-2 py-4 max-[640px]:w-full max-[640px]:border-r-0"
    >
      <div
        style={{
          fontSize: 12,
          color: "var(--text-tertiary)",
          textTransform: "uppercase",
          letterSpacing: "0.04em",
          padding: "0 10px 8px",
        }}
      >
        Source files {files.length > 0 ? `(${files.length})` : ""}
      </div>
      {files.length === 0 && <div style={{ fontSize: 12, color: "var(--text-tertiary)", padding: "0 10px" }}>Generating files…</div>}
      {FILE_GROUP_ORDER.map((g) => {
        const rows = grouped[g];
        if (rows.length === 0) return null;
        const meta = FILE_GROUP_META[g];
        const isCollapsed = collapsed[g];
        return (
          <div key={g} style={{ marginBottom: 6 }}>
            <button
              type="button"
              onClick={() => setCollapsed((c) => ({ ...c, [g]: !c[g] }))}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                width: "100%",
                padding: "6px 10px",
                background: "transparent",
                border: 0,
                color: "var(--text-secondary)",
                fontFamily: "inherit",
                fontSize: 10.5,
                fontWeight: 700,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                cursor: "pointer",
              }}
              aria-expanded={!isCollapsed}
            >
              <span
                aria-hidden
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: meta.dot,
                  flexShrink: 0,
                }}
              />
              <span style={{ flex: 1, textAlign: "left" }}>{meta.label}</span>
              <span style={{ color: "var(--text-tertiary)", fontWeight: 500 }}>{rows.length}</span>
              <span style={{ color: "var(--text-tertiary)", fontSize: 9 }}>{isCollapsed ? "▸" : "▾"}</span>
            </button>
            {!isCollapsed &&
              rows.map((f) => {
                const active = selected === f.path;
                const label = labelByPath.get(f.path) ?? f.path;
                return (
                  <button
                    key={f.path}
                    onClick={() => onSelect(f.path)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      width: "100%",
                      textAlign: "left",
                      border: "none",
                      borderRadius: "var(--radius-sm)",
                      background: active ? "var(--bg-surface)" : "transparent",
                      color: active ? "var(--text-primary)" : "var(--text-secondary)",
                      fontFamily: "inherit",
                      fontSize: 13,
                      fontWeight: active ? 600 : 500,
                      padding: "6px 10px",
                      marginBottom: 2,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                    title={f.path}
                  >
                    <span style={{ marginRight: 8, color: "var(--text-tertiary)" }}>◰</span>
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
                  </button>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}
