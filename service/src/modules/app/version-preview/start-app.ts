import type { Sandbox } from "e2b";
import { isLegacyOrangeScaffoldFingerprint, sourceContainsTransientScaffoldMarker } from "../studio-source-authority";
import { waitForStudioPreviewReadiness } from "../studio-preview-readiness";

const workDir = "/home/user/version/app";
const bundle = "/tmp/atoms-version.tar.gz";

// Only the new VM unpacks the snapshot. Never follow archived links, import
// project secrets or recover any existing app's database, build or tool state.
export const unpackVersion = String.raw`set -eu
umask 077
mkdir /home/user/version
cd /home/user/version
python3 -I - <<'PY'
from pathlib import Path, PurePosixPath
import shutil, tarfile

total = 0
with tarfile.open("/tmp/atoms-version.tar.gz", "r|gz") as archive:
    for index, item in enumerate(archive):
        path = PurePosixPath(item.name)
        parts = path.parts
        if not parts or parts[0] != "app" or ".." in parts or "\\" in item.name:
            raise ValueError("invalid path")
        if not (item.isdir() or item.isfile()) or item.size < 0:
            raise ValueError("unexpected archive entry")
        total += item.size
        if index >= 4000 or total > 64 * 1024 * 1024:
            raise ValueError("archive exceeds preview limits")
        if item.isdir() or any(part.startswith(".") or part in {"node_modules", "pgdata"} for part in parts):
            continue
        if path.name in {"package-lock.json", "npm-shrinkwrap.json", "PG_VERSION"} or path.suffix.lower() in {
            ".db", ".sqlite", ".sqlite3", ".dump", ".pem", ".key", ".p12", ".map", ".tsbuildinfo"
        }:
            continue
        if parts[1:2] == ("dist",) or parts[1:3] in {("frontend", "dist"), ("backend", "dist")}:
            continue
        if "public" in parts[1:-1] and path.suffix.lower() in {".ts", ".tsx", ".jsx", ".sql", ".tgz", ".gz", ".zip"}:
            continue
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        with archive.extractfile(item) as source, target.open("xb") as dest:
            shutil.copyfileobj(source, dest)
Path("/tmp/atoms-version.tar.gz").unlink()
PY
cd app
test -f package.json
if test -d /home/user/app/node_modules; then mv /home/user/app/node_modules ./node_modules; fi
npm install --include=dev --registry=https://registry.npmjs.org --ignore-scripts --no-package-lock --prefer-offline --no-audit --no-fund --legacy-peer-deps --fetch-retries=1 >/dev/null 2>&1`;

// Use the same production output contract as Studio's Fly publish path.
// No dev server, source browser, source maps or dev overlay on a shared URL.
const build = String.raw`set -eu
if test -f frontend/vite.config.ts && test -f backend/tsconfig.json; then
  node node_modules/vite/bin/vite.js build --config frontend/vite.config.ts >/dev/null 2>&1
  node node_modules/typescript/bin/tsc -p backend/tsconfig.json >/dev/null 2>&1
  test -f frontend/dist/index.html && test -f backend/dist/index.js || exit 1
  mkdir -p ../site/frontend ../site/backend
  mv frontend/dist ../site/frontend/
  mv backend/dist ../site/backend/
  cp package.json ../site/
  printf '%s\n' 'import "./backend/dist/index.js";' > ../site/server.js
  find ../site/frontend/dist -type f -name '*.map' -delete
else
major=$(node -p 'parseInt(require("next/package.json").version)')
if test "$major" -ge 16; then set -- --webpack; else set --; fi
node node_modules/next/dist/bin/next build "$@" >/dev/null 2>&1
test -f .next/standalone/server.js
mv .next/standalone ../site
mv .next/static ../site/.next/static
if test -d public; then mv public ../site/public; fi
find ../site/.next/static -type f -name '*.map' -delete
fi
mv node_modules ../node_modules
cd ..
python3 -I -c 'import shutil; shutil.rmtree("app")'`;

const cleanEnv = 'env -i PATH="$PATH" HOME=/home/user NEXT_TELEMETRY_DISABLED=1 DATABASE_URL=pglite:///tmp/atoms-preview-db';

export async function startVersionApp(sandbox: Sandbox, archive: Uint8Array, lifetime: number, signal: AbortSignal): Promise<void> {
  await sandbox.files.write(bundle, Uint8Array.from(archive).buffer, { requestTimeoutMs: 25_000, signal });
  const prepared = await sandbox.commands.run(unpackVersion, { timeoutMs: 60_000, requestTimeoutMs: 65_000, signal });
  if (prepared.exitCode !== 0) throw Error("Snapshot setup failed");
  await sandbox.updateNetwork({ allowInternetAccess: false }, { requestTimeoutMs: 10_000, signal });
  // The normal readiness probe examines /home/user/app, not this isolated snapshot.
  const sourceText = await sandbox.files.read(workDir + "/frontend/src/App.tsx", { format: "text", signal }).catch(() => "");
  if (sourceContainsTransientScaffoldMarker({ sourceText }) || isLegacyOrangeScaffoldFingerprint({ sourceText })) {
    throw Error("Snapshot is a default scaffold");
  }
  const built = await sandbox.commands.run(`${cleanEnv} NODE_ENV=production sh <<'BUILD'\n${build}\nBUILD`, {
    cwd: workDir,
    signal,
    timeoutMs: 120_000,
    requestTimeoutMs: 125_000,
  });
  if (built.exitCode !== 0) throw Error("Snapshot build failed");
  await sandbox.commands.run(`${cleanEnv} NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 node server.js >/dev/null 2>&1`, {
    cwd: "/home/user/version/site",
    background: true,
    timeoutMs: lifetime,
    requestTimeoutMs: 10_000,
  });

  const deadline = Date.now() + 30_000;
  const result = await waitForStudioPreviewReadiness(sandbox, {
    attempts: 30,
    rejectDefaultScaffold: false,
    isCancellationRequested: () => signal.aborted || Date.now() > deadline,
  });
  if (result.status !== "ready" || result.httpStatus !== 200 || !result.rootHtml.trim()) throw Error("Snapshot not ready");
  const renderedHtml = result.rootHtml;
  if (sourceContainsTransientScaffoldMarker({ renderedHtml }) || isLegacyOrangeScaffoldFingerprint({ renderedHtml })) {
    throw Error("Snapshot is a default scaffold");
  }
}
