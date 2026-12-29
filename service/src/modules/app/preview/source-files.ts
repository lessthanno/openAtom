import { loadAppRuntimeEnv, runCaptured } from "@/lib/app-runtime";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Sandbox } from "e2b";
import { posix } from "node:path";
import { normalizeStudioTextFile } from "../studio-file-content";
import { RuntimeOwner } from "../studio-turn-support";
import { type PreviewResources } from "./resources";

export async function sessionFiles(resources: PreviewResources, sid: string, path?: string, opts: { user?: RuntimeOwner } = {}) {
  const runtime = await resources.refs.resolveRuntimeSessionRef(sid, opts.user);

  const liveSession = runtime.session;
  if (!liveSession) throw new NotFoundException({ code: "SESSION_NOT_FOUND", message: "The preview runtime is missing. Restore the preview first." });
  const env = loadAppRuntimeEnv(resources.configService);
  const sandbox = await Sandbox.connect(liveSession.sandboxId, {
    apiKey: env.E2B_API_KEY,
  }).catch(() => null);
  if (!sandbox) {
    throw new NotFoundException({ error: "sandbox no longer reachable" });
  }

  if (path) {
    // Safety: drop any ../ or absolute-path attempts.
    const safe = posix.normalize(path).replace(/^\/+/, "");
    if (safe.split("/").includes("..") || /^(?:pgdata|\.next|(?:frontend\/|backend\/)?dist)(?:\/|$)/.test(safe))
      throw new BadRequestException({ code: "INVALID_PATH", message: "Path is outside the project." });
    const abs = `${liveSession.workDir}/${safe}`;
    try {
      const content = normalizeStudioTextFile(await sandbox.files.read(abs, { format: "text" }));
      return { path: safe, content };
    } catch (e) {
      throw new NotFoundException({
        error: "read failed: " + (e instanceof Error ? e.message : "unknown"),
      });
    }
  }

  // Keep this dead simple — xargs + nested quotes blew up earlier.
  // Two separate runs: find paths, then stat for sizes. Max 200 files.
  const extExpr = ["ts", "tsx", "js", "jsx", "mjs", "vue", "svelte", "json", "md", "toml", "css", "html", "sql", "prisma", "yaml", "yml"].map((e) => `-name '*.${e}'`).join(" -o ");
  const findPaths =
    `cd ${liveSession.workDir} && ` +
    `find . -type f \\( ${extExpr} \\) ` +
    `-not -path './node_modules/*' -not -path './.next/*' -not -path './dist/*' -not -path './frontend/dist/*' -not -path './backend/dist/*' -not -path './pgdata/*' ` +
    `-not -path './.claude/*' -not -path './.cursor/*' -not -path './.git/*' ` +
    `-not -path './.turbo/*' -not -path './.harness-runtime/*' 2>/dev/null | head -200`;
  const pathsRes = await runCaptured(sandbox, findPaths, {
    timeoutMs: 15_000,
    requestTimeoutMs: 20_000,
  });
  const paths = (pathsRes.stdout || "")
    .split("\n")
    .map((l) => l.trim().replace(/^\.\//, ""))
    .filter(Boolean);
  // Size via a separate `stat -c %s` per file (a single shell loop).
  const sizesMap: Record<string, number> = {};
  if (paths.length > 0) {
    const statCmd =
      `cd ${liveSession.workDir} && ` +
      `for p in ${paths.map((p) => `'${p.replace(/'/g, "'\\''")}'`).join(" ")}; do ` +
      `printf "%s %s\\n" "$(stat -c %s "$p" 2>/dev/null || echo 0)" "$p"; done`;
    const sres = await runCaptured(sandbox, statCmd, {
      timeoutMs: 10_000,
      requestTimeoutMs: 15_000,
    });
    for (const line of (sres.stdout || "").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      const sp = t.indexOf(" ");
      if (sp <= 0) continue;
      const size = parseInt(t.slice(0, sp), 10) || 0;
      const p = t.slice(sp + 1);
      sizesMap[p] = size;
    }
  }
  const files = paths.map((p) => ({ path: p, size: sizesMap[p] ?? 0 })).sort((a, b) => a.path.localeCompare(b.path));
  return {
    sid: liveSession.sessionId,
    buildSessionId: runtime.buildSessionId,
    count: files.length,
    files,
  };
}
