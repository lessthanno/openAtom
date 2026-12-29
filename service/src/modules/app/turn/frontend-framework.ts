import { selectStack, webStacks } from "./stack-selection";
import { posix } from "node:path";
import type { WorkspaceSnapshot } from "@atoms-demo/harness";

type Files = readonly Pick<WorkspaceSnapshot["files"][number], "path" | "text">[];
const entry = "frontend/src/main.tsx";
const component = "frontend/src/App.tsx";

export function requestsVue3(request: string) {
  const selected = selectStack(request);
  return selected.ok && selected.stack === "vue";
}

export function vueProject(files: Files) {
  return files.some(f => f.path === entry && /from\s*['"]vue['"]/.test(f.text ?? ""));
}

export function vueStarter(files: Files) {
  const source = new Map(files.map(f => [f.path, f.text]));
  if (!source.get(component)?.includes("ATOMS_TRANSIENT_SCAFFOLD_V1") ||
      !source.get(entry)?.includes("react-dom/client") || !source.get("package.json")) return [];
  const pkg = JSON.parse(source.get("package.json")!);
  pkg.dependencies.vue = webStacks.vue.version;
  return [
    { path: "package.json", data: JSON.stringify(pkg, null, 2) + "\n" },
    { path: component, data: `// ATOMS_TRANSIENT_SCAFFOLD_V1
import { defineComponent, h } from "vue";
export default defineComponent({ setup: () => () => h("main", { "data-atoms-transient-scaffold": "v1" }, "Building your app") });
` },
    { path: entry, data: `import { createApp } from "vue";
import App from "./App";
import "./index.css";

createApp(App).mount("#root");
` },
  ];
}

// Validate the actual entry and component graph in addition to the browser mount.
export function vueSourceIssues(files: Files) {
  const source = new Map(files.map(f => [f.path, f.text ?? ""]));
  const main = source.get(entry) || "";
  let version: string | undefined;
  try { version = JSON.parse(source.get("package.json") ?? "{}").dependencies?.vue; } catch { /* incomplete package */ }
  if (!/^[~^]?3\./.test(version ?? "") || !vueProject(files) ||
      !/createApp\s*\(\s*App\s*\)\s*\.mount\s*\(\s*['"]#root['"]\s*\)/.test(main) ||
      !/import\s+App\s+from\s+['"]\.\/App(?:\.tsx)?['"]/.test(main)) {
    return ["Restore the Vue 3 dependency and native main.tsx entry: import App from './App'; createApp(App).mount('#root')."];
  }
  const seen = new Set<string>();
  function visit(path: string): string {
    if (seen.has(path)) return "";
    seen.add(path);
    const text = source.get(path) || "";
    const imports = [...text.matchAll(/\bfrom\s*["'](\.\.?\/[^'"]+)["']/g)].map(([, spec]) => {
      const base = posix.join(posix.dirname(path), spec);
      return visit([base, base + ".ts", base + ".tsx", base + "/index.ts"].find(p => source.has(p)) ?? base);
    });
    return [text, ...imports].join("\n");
  }
  const code = visit(entry).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  return /from\s*['"]react(?:-dom(?:\/client)?)?['"]/.test(code) || !/\bdefineComponent\s*\(/.test(code) ||
    !/\b(?:ref|shallowRef|reactive|computed|shallowReactive)\s*(?:<[^;]+?>)?\s*\(/.test(code)
    ? ["Use actual Vue 3 defineComponent and Vue reactive state in the mounted app. Remove React rendering and hooks."] : [];
}
