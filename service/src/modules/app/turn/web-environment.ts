import { posix } from "node:path";
import { createHash } from "node:crypto";
import type { WorkspaceSnapshot } from "@atoms-demo/harness";
import type { Sandbox } from "e2b";
import { vueSourceIssues } from "./frontend-framework";
import { webStacks, type WebStack } from "./stack-selection";

type Files = readonly Pick<WorkspaceSnapshot["files"][number], "path" | "text">[];
type FileWrite = { path: string; data: string };
const read = (files: Files, name: string) => files.find((f) => f.path === name)?.text ?? "";
const initial = "ATOMS_TRANSIENT_SCAFFOLD_V1";
const src = "frontend/src/";
const config = "frontend/vite.config.ts";
const index = "frontend/index.html";
const retired = [src + "main.tsx", src + "App.tsx"];
// Fail closed on drift. Refresh these digests together with the scaffold tests.
const pristine: Record<string, string> = {
  "frontend/src/App.tsx": "a7e7a3ad9337239edf60a763ba98a7637f9d1470eeb97422bba146104cee47cb",
  "frontend/src/main.tsx": "c997bd61148a86e2c86794e75e7121b4b1f332b8fde14c476aea791f8e542ab0",
  "frontend/index.html": "06b7c5f1f876e74f93ad1170e902491f5e78dcd7fff9e529e50de9a0d4387b08",
  "frontend/vite.config.ts": "bbc45b3f563b1c20e13bdb0f95e6fd78f1f1e32bb04d675c6b79b1fd49a25cd0",
  "tsconfig.json": "b56985be0f3e3af1ca99bc42171bf7f7cb07fbeee64db3861f22e3a6a3fe977b",
  "package.json": "88fc39ab5546bd884c79379e6dff6b6f97a123ec26aa9134937984669c48c0e5",
  "README.md": "3a9c7aac2df6c6929addd55eaf5876d46a356a1f8dfb9954deb25b3f55437439",
  "CLAUDE.md": "67ef368fa5b1f303af663a18f5c25b57ed479666bed1d69d0394ec6afdc33d73",
};
// Reviewed production image carries the older guidance and a marked body.
const image: Record<string,string> = {
  "frontend/index.html":"df141aeed74e6321fb6585ffab702952bc54812e5318b69fb412a5caa629a516",
  "CLAUDE.md":"a7bf342fd6d92c56f619b192f3ac4bf9f904d6a66cc2e4b5e907675541162138",
};
const matches = (name: string, text: string) => {
  const digest = createHash("sha256").update(text).digest("hex");
  return digest === pristine[name] || digest === image[name];
};
const programs = {
  vue: {
    entry: "main.ts",
    plugin: 'import vue from "@vitejs/plugin-vue";',
    plugins: "[vue()]",
    main: 'import { createApp } from "vue";\nimport App from "./App.vue";\nimport "./index.css";\ncreateApp(App).mount("#root");\n',
    starter: '<!-- ATOMS_TRANSIENT_SCAFFOLD_V1 -->\n<template><main data-atoms-transient-scaffold="v1">Starting</main></template>\n',
  },
  angular: {
    entry: "main.ts",
    plugin: "",
    plugins: "[]",
    main: 'import "@angular/compiler";\nimport { provideZonelessChangeDetection } from "@angular/core";\nimport { bootstrapApplication } from "@angular/platform-browser";\nimport App from "./app.component";\nimport "./index.css";\nvoid bootstrapApplication(App, {providers:[provideZonelessChangeDetection()]});\n',
    starter:
      '// ATOMS_TRANSIENT_SCAFFOLD_V1\nimport { Component } from "@angular/core";\nexport default class App {}\nComponent({selector:"#root", standalone:true, template:\'<main data-atoms-transient-scaffold="v1">Starting</main>\'})(App);\n',
  },
  svelte: {
    entry: "main.ts",
    plugin: 'import { svelte } from "@sveltejs/vite-plugin-svelte";',
    plugins: "[svelte()]",
    main: 'import { mount } from "svelte";\nimport App from "./App.svelte";\nimport "./index.css";\nconst target = document.getElementById("root")!;\nconst instance = mount(App, { target });\nif (instance && target.childElementCount) Object.defineProperty(target, "__studioMounted", {value: "svelte"});\n',
    starter: '<!-- ATOMS_TRANSIENT_SCAFFOLD_V1 -->\n<main data-atoms-transient-scaffold="v1">Starting</main>\n',
  },
  vanilla: {
    entry: "main.js",
    plugin: "",
    plugins: "[]",
    main: 'import render from "./render.js";\nimport "./index.css";\nconst target = document.getElementById("root");\nrender(target);\nif (target.childElementCount) Object.defineProperty(target, "__studioMounted", {value:"vanilla"});\n',
    starter: '// ATOMS_TRANSIENT_SCAFFOLD_V1\nexport default function render(root) { root.textContent = "Starting"; }\n',
  },
};
export function mountedStack(files: Files): WebStack | undefined {
  const html = read(files, index);
  const entry = html.match(/<script\b[^>]*\bsrc=["']\/src\/(main\.[jt]sx?)["']/i)?.[1];
  if (html && !entry) return;
  const main = read(files, src + (entry ?? "main.tsx"));
  if (/from\s*["']vue["']/.test(main)) return "vue";
  if (/from\s*["']@angular\/platform-browser["']/.test(main)) return "angular";
  if (/from\s*["']svelte["']/.test(main)) return "svelte";
  if (/__studioMounted.*vanilla/.test(main)) return "vanilla";
  if (/from\s*["']react-dom\/client["']/.test(main)) return "react";
}

const reactDeps = ["react", "react-dom", "@types/react", "@types/react-dom", "@vitejs/plugin-react"];
export function environmentFiles(stack: WebStack, files: Files): FileWrite[] {
  if (stack === "react" || mountedStack(files) !== "react") return [];
  if (!Object.keys(pristine).every((path) => matches(path, read(files, path)))) return [];
  const profile = webStacks[stack],
    program = programs[stack];
  const pkg = JSON.parse(read(files, "package.json"));
  for (const name of reactDeps) {
    delete pkg.dependencies[name];
    delete pkg.devDependencies[name];
  }
  Object.assign(pkg.dependencies, profile.packages);
  const ts = JSON.parse(read(files, "tsconfig.json"));
  delete ts.compilerOptions.jsx;
  if (stack === "vanilla") ts.compilerOptions.allowJs = true;
  if (stack === "vue") pkg.scripts.build = "vue-tsc --noEmit && " + pkg.scripts.build;
  const changes: FileWrite[] = [
    { path: "package.json", data: JSON.stringify(pkg, null, 2) + "\n" },
    { path: "tsconfig.json", data: JSON.stringify(ts, null, 2) + "\n" },
    { path: src + profile.file, data: program.starter },
    { path: src + program.entry, data: program.main },
    { path: config, data: read(files, config).replace('import react from "@vitejs/plugin-react";', program.plugin).replace("[react()]", program.plugins) },
    { path: index, data: read(files, index).replace(' data-atoms-transient-scaffold="v1"', '').replace("<!-- ATOMS_TRANSIENT_SCAFFOLD_V1 -->","").replace("/src/main.tsx", "/src/" + program.entry) },
  ];
  if (stack === "svelte") changes.push({ path: src + "studio-entry.d.ts", data: '/// <reference types="svelte" />\n' });
  if (stack === "vue")
    changes.push({
      path: src + "studio-entry.d.ts",
      data: 'declare module "*.vue" { import type { DefineComponent } from "vue"; const component: DefineComponent; export default component; }\n',
    });
  for (const path of ["CLAUDE.md", "README.md"])
    changes.push({
      path,
      data: read(files, path).replaceAll("App.tsx", profile.file).replace("React + TypeScript", profile.title).replaceAll("React", profile.title),
    });
  if (changes.some((f) => !Object.hasOwn(pristine, f.path) && files.some((ex) => ex.path.toLowerCase() === f.path.toLowerCase()))) return [];
  return changes;
}

// Only a stock starter is eligible. Recheck all affected files on the actual sandbox
// before the first write, including after a sandbox replacement.
export async function installEnvironment(fs: Pick<Sandbox["files"], "read" | "write" | "remove" | "exists">, dir: string, changes: FileWrite[], before: Files, sync?: () => Promise<void>) {
  if (!changes.length) return;
  const full = (path: string) => dir + "/" + path;
  await Promise.all(
    [...retired, ...changes.map((f) => f.path)].map(async (path) => {
      if (Object.hasOwn(pristine, path) ? !matches(path, read(before, path)) || read(before,path) !== await fs.read(full(path)) : await fs.exists(full(path)))
        throw new Error("Starter changed before initialization: " + path);
    })
  );
  const lock = full("package-lock.json");
  const oldLock = sync && await fs.exists(lock) ? await fs.read(lock) : undefined;
  try {
    await fs.write(changes.map((f) => ({ ...f, path: full(f.path) })));
    for (const path of retired) {
      if (!matches(path, await fs.read(full(path)))) throw new Error("Starter changed while initializing: " + path);
      await fs.remove(full(path));
    }
    await sync?.();
  } catch (error) {
    // Only revert our own starter writes. Never overwrite edits made concurrently.
    try {
      for (const {path,data} of changes) {
        const file = full(path);
        if (!(await fs.exists(file)) || await fs.read(file) !== data) continue;
        if (Object.hasOwn(pristine,path)) await fs.write(file,read(before,path));
        else await fs.remove(file);
      }
      for (const path of retired) if (!await fs.exists(full(path))) await fs.write(full(path),read(before,path));
      if (sync && await fs.read(full("package.json")) === read(before,"package.json")) {
        if (oldLock !== undefined) await fs.write(lock,oldLock);
        else if (await fs.exists(lock)) await fs.remove(lock);
        await sync();
      }
    } catch (rollback) {
      throw new AggregateError([error,rollback], "Starter recovery failed: " + String(error));
    }
    throw error;
  }
}

// Restrict reactivity evidence to imports reachable from the mounted SFC.
function reactiveGraph(files: Files, entry: string) {
  const seen = new Set<string>();
  function visit(path: string): boolean {
    if (seen.has(path)) return false;
    seen.add(path);
    const code = read(files, path).replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    if (/from\s*["']vue["']/.test(code) && /\b(?:ref|computed|reactive|shallowRef|shallowReactive)\s*(?:<[^;]+?>)?\s*\(/.test(code)) return true;
    for (const [, name] of code.matchAll(/\bfrom\s*["'](\.\.?\/[^'"]+)["']/g)) {
      const target = posix.join(posix.dirname(path), name);
      if ([target, target + ".ts", target + ".js", target + ".vue", target + "/index.ts"].some(visit)) return true;
    }
    return false;
  }
  return visit(entry);
}

export function stackIssues(stack: WebStack, files: Files, legacyVue = false, request = ""): string[] {
  if (stack === "vue" && legacyVue) return vueSourceIssues(files);
  const { file, title, rule, packages } = webStacks[stack];
  const app = read(files, src + file);
  const issues: string[] = [];
  if (!app.trim() || app.includes(initial)) issues.push("Replace the starter in " + src + file + ".");
  if (mountedStack(files) !== stack) issues.push("Wrong entry framework. Restore " + title + ".");
  let pkg;
  try {
    pkg = JSON.parse(read(files, "package.json"));
  } catch {
    return [...issues, "Invalid package.json."];
  }
  const deps = pkg?.dependencies ?? {};
  if (stack === "react") {
    const main = read(files, src + "main.tsx");
    if (!["react", "react-dom"].every((d) => deps[d] === webStacks.react.version)) issues.push("Restore selected React versions.");
    if (!/\bcreateRoot\s*\(/.test(main) || !/\.render\s*\(/.test(main)) issues.push("Restore React DOM createRoot and render.");
    return issues;
  }
  for (const [name, version] of Object.entries(packages)) if (deps[name] !== version) issues.push("Restore " + name + "@" + version + " in dependencies.");
  const program = programs[stack];
  if (read(files, src + program.entry).trim() !== program.main.trim())
    issues.push("Restore the provided " + program.entry + " entry exactly:\n" + program.main);
  if (!read(files, index).includes("/src/" + program.entry)) issues.push("Restore the script in frontend/index.html.");
  const vite = read(files, config);
  if (!vite.includes(program.plugin) || !vite.includes(program.plugins) || vite.includes("@vitejs/plugin-react"))
    issues.push("Restore the selected Vite plugins " + program.plugins + ".");
  const sources = files.filter((f) => f.path.startsWith(src) && /\.(?:[jt]sx?|svelte|vue)$/.test(f.path));
  if (
    reactDeps.some((d) => deps[d] || pkg?.devDependencies?.[d]) ||
    sources.some((f) => /\.tsx$/.test(f.path) || /\b(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"]react(?:-dom)?(?:\/|['"])/.test(f.text ?? ""))
  )
    issues.push("Remove React starter files, imports and dependencies.");
  if (stack === "vue") {
    if (!/<template[\s>]/.test(app) || !/<script\b[^>]*\bsetup\b/.test(app)) issues.push(rule);
    if (/响应式|\breactive\b/i.test(request) && !reactiveGraph(sources, src + file)) issues.push("Use Vue reactive state for the requested behavior.");
  }
  if (
    (stack === "angular" && (!/\bComponent\s*\(/.test(app) || !/from\s*['"]@angular\/core['"]/.test(app))) ||
    (stack === "vanilla" && !/export\s+default\s+/.test(app))
  )
    issues.push(rule);
  return issues;
}
