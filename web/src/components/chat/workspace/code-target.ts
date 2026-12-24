export type CodeTarget = {
  mode: "read" | "diff" | "terminal" | "search";
  path: string;
  turnId?: string;
  toolId?: string;
  command?: string;
  output?: string;
  additions?: number;
  deletions?: number;
  live?: boolean;
  line?: number;
};

export function tabKey(target: CodeTarget) {
  const log = target.mode === "search" || target.mode === "terminal";
  return JSON.stringify([
    target.turnId || (target.live ? "working" : "unavailable"),
    target.mode,
    target.path,
    log ? target.toolId || target.command : null,
  ]);
}

export function activate(tabs: CodeTarget[], target: CodeTarget) {
  const index = tabs.findIndex((item) => tabKey(item) === tabKey(target));
  return index < 0 ? [...tabs, target] : tabs.map((item, i) => (i === index ? { ...item, ...target } : item));
}

export function searchLocation(value: string) {
  const match = value
    .trim()
    .replace(/^\/home\/user\/app\//, "")
    .replace(/^\.\//, "")
    .match(/^([\w@./+\-\[\]() ]+\.[a-z0-9]+)(?::(\d+))?(?::|$)/i);
  if (!match || match[1].startsWith("/") || match[1].split("/").includes("..")) return null;
  return { path: match[1], line: Number(match[2]) || 1 };
}
