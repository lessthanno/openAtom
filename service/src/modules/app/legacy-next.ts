/** Detect the original single-package app without mistaking leftover dependencies for a Next workspace. */
export function isLegacyNextWorkspace(files: readonly { path: string; text?: string }[]): boolean {
  const paths = new Set(files.map((file) => file.path));
  if (paths.has("frontend/vite.config.ts") || paths.has("backend/src/db.ts") || !paths.has("app/page.tsx") || !paths.has("lib/db.ts")) return false;
  try {
    const pkg = JSON.parse(files.find((file) => file.path === "package.json")?.text ?? "{}");
    return typeof pkg?.dependencies?.next === "string" && Boolean(pkg.dependencies.next.trim());
  } catch {
    return false;
  }
}
