import { runCaptured, shellEscape } from "@/lib/app-runtime";
import { type SessionRecord } from "@/lib/e2b-sessions";
import { extractBlockingGeneratedHtmlSignals, hasBlockingFullPageMountGate } from "@/lib/generated-app-render-check";
import { Sandbox } from "e2b";
import type { verifyPublicPreviewAssets } from "./public-assets";

export async function verifyGeneratedAppRender(
  sandbox: Sandbox,
  session: SessionRecord,
  checkAssets: typeof verifyPublicPreviewAssets,
  legacy = false
): Promise<{ ok: boolean; issues: string[] }> {
  const issues: string[] = [];

  // Verify against the current render only. Vite keeps historical errors
  // in /tmp/preview-dev.log, so a transient "Module not found" while files are
  // being written must not poison every later successful verification.
  await runCaptured(sandbox, "bash -lc ': > /tmp/preview-dev.log; rm -f /tmp/atoms-verify.html'", {
    cwd: session.workDir,
    timeoutMs: 10_000,
    requestTimeoutMs: 15_000,
  });

  const [typeCheck, pageCheck] = await Promise.all([
    runCaptured(sandbox, "npx --no-install tsc --noEmit --pretty false", {
      cwd: session.workDir,
      timeoutMs: 45_000,
      requestTimeoutMs: 60_000,
    }),
    runCaptured(sandbox, `curl -sS -o /tmp/atoms-verify.html -w "%{http_code}" http://localhost:3000/`, {
      cwd: session.workDir,
      timeoutMs: 15_000,
      requestTimeoutMs: 20_000,
    }),
  ]);

  // Give Vite a short moment to flush any compile/runtime diagnostics caused
  // by the request above before reading the fresh log.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const uiRoots = legacy ? 'root / "app", root / "components"' : 'root / "frontend/src"';
  const [logCheck, componentRefCheck, visualStyleCheck, sourceFileList] = await Promise.all([
    runCaptured(
      sandbox,
      `bash -lc "if [ -f /tmp/preview-dev.log ]; then ` +
        `tail -120 /tmp/preview-dev.log | grep -iE 'Failed to resolve import|Module not found|Can.t resolve|Failed to compile|Hydration failed|Unhandled Runtime Error|ReferenceError|TypeError' | tail -40; fi"`,
      { cwd: session.workDir, timeoutMs: 10_000, requestTimeoutMs: 15_000 }
    ),
    runCaptured(
      sandbox,
      `bash -lc ${shellEscape(`python3 - <<'PY'
import re
from pathlib import Path

root = Path(".")
components_dir = root / "${legacy ? "components" : "frontend/src/components"}"
if not components_dir.exists():
    raise SystemExit(0)

source_files = [
    path
    for directory in (${uiRoots},)
    if directory.exists()
    for path in directory.rglob("*") if path.suffix in {".tsx", ".ts", ".vue", ".js", ".svelte"}
]

for component in sorted(p for p in components_dir.glob("*") if p.suffix in {".tsx", ".vue", ".svelte"}):
    name = component.stem
    pattern = re.compile(rf"\\b{re.escape(name)}\\b")
    referenced = False
    for source in source_files:
        if source == component:
            continue
        try:
            text = source.read_text(errors="ignore")
        except OSError:
            continue
        if f"@/components/{name}" in text or pattern.search(text):
            referenced = True
            break

    if not referenced:
        print(f"{component.as_posix()} is not referenced outside itself")
PY`)}`,
      { cwd: session.workDir, timeoutMs: 10_000, requestTimeoutMs: 15_000 }
    ),
    runCaptured(
      sandbox,
      `bash -lc ${shellEscape(`python3 - <<'PY'
import re
from pathlib import Path

root = Path(".")
source_files = []
for directory in (${uiRoots},):
    if directory.exists():
        source_files.extend(p for p in directory.rglob("*") if p.suffix in {".tsx", ".ts", ".vue", ".js", ".svelte"})

visual_sources = []
style_signal_count = 0
for path in source_files:
    if path.as_posix() in {"frontend/src/main.tsx", "frontend/src/main.ts", "frontend/src/main.js"}:
        continue
    text = path.read_text(errors="ignore")
    signals = len(re.findall(r"\\b(?:className|class)\\s*=", text))
    signals += len(re.findall(r"\\bstyle\\s*=\\s*\\{\\{", text))
    signals += len(re.findall(r"import\\s+['\\"][^'\\"]+\\.css['\\"]", text))
    if signals:
        visual_sources.append(path.as_posix())
        style_signal_count += signals

custom_css = []
for css_path in (root / "${legacy ? "app" : "frontend/src"}").rglob("*.css"):
    if css_path.as_posix() in {"frontend/src/placeholder.css"}:
        continue
    css = css_path.read_text(errors="ignore").strip()
    if len(css) > 120 and re.search(r"[.#][A-Za-z0-9_-]+\\s*[,{]", css):
        custom_css.append(css_path.as_posix())

if style_signal_count < 6 and not custom_css:
    print(
        "Visible app appears under-styled: found "
        f"{style_signal_count} className/style/CSS import signals in generated route/component files. "
        "Use inline style objects or imported CSS to create real layout, spacing, cards, buttons, colors, and responsive hierarchy."
    )
PY`)}`,
      { cwd: session.workDir, timeoutMs: 10_000, requestTimeoutMs: 15_000 }
    ),
    runCaptured(sandbox, `bash -lc ${shellEscape(`find ${legacy ? "app components lib" : "frontend/src backend/src"} -type f \\( -name '*.ts' -o -name '*.tsx' -o -name '*.vue' -o -name '*.svelte' -o -name '*.js' \\) -print 2>/dev/null || true`)}`, {
      cwd: session.workDir,
      timeoutMs: 10_000,
      requestTimeoutMs: 15_000,
    }),
  ]);

  if (typeCheck.exitCode !== 0) {
    issues.push("TypeScript check failed:\n" + (typeCheck.stdout || typeCheck.stderr || "(no output)").slice(-3000));
  }

  const status = (pageCheck.stdout || "").trim();
  if (status !== "200") {
    issues.push(`Main page did not return HTTP 200. Got: ${status || "(empty)"}\n` + (pageCheck.stderr || "").slice(-1000));
  }

  let renderedHtml = "";
  try {
    renderedHtml = await sandbox.files.read("/tmp/atoms-verify.html");
  } catch {
    // The HTTP status and Vite log checks above remain authoritative when a
    // recycled sandbox loses the temporary curl output between operations.
  }
  const htmlSignals = extractBlockingGeneratedHtmlSignals(renderedHtml);
  if (htmlSignals.length > 0) {
    issues.push(`Rendered HTML contains blocking error/scaffold text:\n${htmlSignals.join("\n").slice(-2000)}`);
  }

  const logSignals = (logCheck.stdout || "").trim();
  if (logSignals) {
    issues.push(`${legacy ? "Next.js" : "Vite"} log contains blocking errors:\n${logSignals.slice(-3000)}`);
  }

  const componentRefSignals = (componentRefCheck.stdout || "").trim();
  if (componentRefSignals) {
    issues.push(`Generated component files are not mounted or referenced:\n${componentRefSignals.slice(-3000)}`);
  }

  const visualStyleSignals = (visualStyleCheck.stdout || "").trim();
  if (visualStyleSignals) {
    issues.push(`Generated app does not have enough visible styling:\n${visualStyleSignals.slice(-3000)}`);
  }

  const blockingMountGateFiles: string[] = [];
  const pagePath = legacy ? /^app\/(?:[A-Za-z0-9._@()\[\]-]+\/)*(?:page|layout)\.tsx$/ : /^frontend\/src\/(?:[A-Za-z0-9._@()\[\]-]+\/)*(?:App\.(?:tsx|svelte|vue)|app\.component\.ts|render\.js)$/;
  for (const relativePath of (sourceFileList.stdout || "").split("\n")) {
    const cleanPath = relativePath.trim();
    if (!pagePath.test(cleanPath) || cleanPath.split("/").includes("..")) continue;
    try {
      const source = await sandbox.files.read(`${session.workDir}/${cleanPath}`);
      if (hasBlockingFullPageMountGate(source)) {
        blockingMountGateFiles.push(cleanPath);
      }
    } catch {
      // TypeScript and HTTP checks still report unreadable/missing route files.
    }
  }
  if (blockingMountGateFiles.length > 0) {
    issues.push(
      "Generated route hides the entire viewport until a client mount effect runs: " +
        blockingMountGateFiles.join(", ") +
        ". Keep the page shell visible during SSR and gate only the time/random/browser-dependent fragment."
    );
  }

  issues.push(...(await checkAssets(session.previewUrl)));

  return { ok: issues.length === 0, issues };
}
