import type { Sandbox } from "e2b";
import { STUDIO_TRANSIENT_SCAFFOLD_ATTR } from "@/modules/app/studio-source-authority";

// Old warm images stamp the root as well as the starter page. Only migrate
// the stock wrapper, before taking the baseline for the turn.
export async function migrateStudioScaffoldLayout(sandbox: Pick<Sandbox, "files">, workDir: string) {
  const index = workDir + "/frontend/index.html";
  const html = await sandbox.files.read(index, { format: "text" }).catch(() => "");
  // Older Vite images put the placeholder marker on the static shell too.
  // Only touch the exact starter boilerplate. The real guard stays on App.tsx.
  if (typeof html === "string" && html.includes("<title>AI App</title>")) {
    const stock =
      /<body data-atoms-transient-scaffold="v1">\s*<!-- ATOMS_TRANSIENT_SCAFFOLD_V1 -->\s*(?=<div id="root"><\/div>\s*<script type="module" src="\/src\/main.tsx"><\/script>\s*<\/body>)/;
    if (stock.test(html)) {
      await sandbox.files.write(index, html.replace(stock, "<body>\n    "));
      return true;
    }
  }
  const path = workDir + "/app/layout.tsx";
  const source = await sandbox.files.read(path, { format: "text" }).catch(() => "");
  if (typeof source !== "string") return false;
  const migrated = migrateLegacyLayout(source);
  if (migrated === source) return false;
  await sandbox.files.write(path, migrated);
  return true;
}

export function migrateLegacyLayout(source: string): string {
  if (!source.includes(STUDIO_TRANSIENT_SCAFFOLD_ATTR)) return source;
  if (!source.includes("export default function RootLayout(") || !source.includes('title: "AI App"')) return source;
  const stockRoot = /<html lang="[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*" suppressHydrationWarning data-atoms-transient-scaffold="v1">\s*<body>\s*\{children\}\s*<\/body>\s*<\/html>/;
  if (!stockRoot.test(source)) return source;
  return source.replace(stockRoot, (root) => root.replace(" " + STUDIO_TRANSIENT_SCAFFOLD_ATTR, ""));
}
