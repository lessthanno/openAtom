/** Builds the generated app inside its sandbox and describes how it runs on Fly.io. */
import type { Sandbox } from "e2b";
import { runCaptured, type SseSend } from "./app-runtime";

export const WEB_APP_DATA_VOLUME = "app_data";
export const WEB_APP_DATA_VOLUME_SIZE_GB = 1;
export const WEB_APP_DATABASE_URL = "pglite:///data/pgdata";
export const WEB_APP_MEMORY_MB = 1024;
export const PUBLIC_DEPLOYMENT_STABILITY_WINDOW_MS = 30_000;
// E2B caps sandbox lifetime / per-RPC timeout at 1h. See app-runtime.ts.
const E2B_MAX_TIMEOUT_MS = 60 * 60 * 1000;

export type PublicDeploymentProbe = {
  attempts: number;
  status: number;
};

type DeliveryManifestReadProbe = {
  method?: unknown;
  url?: unknown;
};

/**
 * Derive safe, read-only public readiness endpoints from the delivery contract.
 * Publish verification must never replay mutation probes against production.
 */
export function extractPublicReadinessPathsFromDeliveryManifest(raw: string | null | undefined): string[] {
  const paths = new Set<string>(["/"]);
  if (!raw?.trim()) return [...paths];

  let manifest: unknown;
  try {
    manifest = JSON.parse(raw);
  } catch {
    return [...paths];
  }

  if (!manifest || typeof manifest !== "object") return [...paths];
  const persistence = (manifest as { persistence?: unknown }).persistence;
  if (!Array.isArray(persistence)) return [...paths];

  for (const entry of persistence) {
    if (!entry || typeof entry !== "object") continue;
    const read = (entry as { read?: DeliveryManifestReadProbe }).read;
    if (!read || typeof read !== "object") continue;
    const method = typeof read.method === "string" ? read.method.toUpperCase() : "GET";
    const path = typeof read.url === "string" ? read.url.trim() : "";
    if ((method !== "GET" && method !== "HEAD") || !path.startsWith("/") || path.startsWith("//") || path.includes("{{")) continue;
    try {
      const parsed = new URL(path, "https://atoms.invalid");
      if (parsed.origin === "https://atoms.invalid") paths.add(`${parsed.pathname}${parsed.search}`);
    } catch {
      // Ignore malformed optional probes; the browser delivery gate validates
      // the full manifest before publish.
    }
  }

  return [...paths];
}

export async function waitForPublicDeploymentReady(
  url: string,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    intervalMs?: number;
    stabilityWindowMs?: number;
    paths?: string[];
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {}
): Promise<PublicDeploymentProbe> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 2_000;
  const stabilityWindowMs = options.stabilityWindowMs ?? PUBLIC_DEPLOYMENT_STABILITY_WINDOW_MS;
  const paths = options.paths?.length ? [...new Set(options.paths)] : ["/"];
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const deadline = now() + timeoutMs;
  let attempts = 0;
  let lastStatus = 0;
  let consecutiveReadySince: number | null = null;

  while (now() <= deadline) {
    attempts += 1;
    try {
      let allReady = true;
      for (const path of paths) {
        const target = new URL(path, url).toString();
        const response = await fetchImpl(target, {
          headers: {
            accept: path === "/" ? "text/html,application/xhtml+xml" : "application/json,*/*",
            "cache-control": "no-cache",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(Math.min(10_000, Math.max(1_000, timeoutMs))),
        });
        lastStatus = response.status;
        // Drain the response so undici can reuse the connection during retries.
        await response.body?.cancel().catch(() => undefined);
        if (!response.ok) {
          allReady = false;
          break;
        }
      }
      if (allReady) {
        const observedAt = now();
        consecutiveReadySince ??= observedAt;
        if (observedAt - consecutiveReadySince >= stabilityWindowMs) return { attempts, status: lastStatus };
      } else {
        consecutiveReadySince = null;
      }
    } catch {
      lastStatus = 0;
      consecutiveReadySince = null;
    }

    if (now() + intervalMs > deadline) break;
    await sleep(intervalMs);
  }

  const suffix = lastStatus > 0 ? ` (last HTTP status ${lastStatus})` : "";
  throw new Error(
    `Public deployment did not become ready: it did not remain continuously healthy for ${Math.ceil(stabilityWindowMs / 1000)} seconds within ` +
      `${Math.ceil(timeoutMs / 1000)} seconds${suffix}.`
  );
}

export function makeFlyAppName(sessionId: string): string {
  const trimmed = sessionId.replace(/^s_/, "").slice(0, 16);
  return `atoms-${trimmed}`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildIsolatedDeployCopyCommand(workDir: string, buildDir: string): string {
  const quotedWorkDir = shellQuote(workDir);
  const quotedBuildDir = shellQuote(buildDir);
  return [
    "set -e",
    `rm -rf ${quotedBuildDir}`,
    `mkdir -p "$(dirname ${quotedBuildDir})"`,
    // Preserve package-manager symlinks inside node_modules so the isolated
    // production build can still resolve Vite and TypeScript from .bin.
    `if command -v rsync >/dev/null 2>&1; then`,
    `  mkdir -p ${quotedBuildDir}`,
    `  rsync -a --delete --exclude='frontend/dist' --exclude='backend/dist' --exclude='dist' --exclude='.next' --exclude='pgdata' ${quotedWorkDir}/ ${quotedBuildDir}/`,
    "else",
    `  mkdir -p ${quotedBuildDir} && tar -C ${quotedWorkDir} --exclude='./pgdata' --exclude='./.next' --exclude='./frontend/dist' --exclude='./backend/dist' --exclude='./dist' -cf - . | tar -C ${quotedBuildDir} -xf -`,
    "fi",
    // If the root node_modules itself is a symlink, materialize just that root
    // directory so the isolated build does not emit absolute symlink targets.
    `if [ -L ${quotedBuildDir}/node_modules ]; then`,
    `  node_modules_target="$(realpath ${quotedWorkDir}/node_modules)"`,
    `  rm -f ${quotedBuildDir}/node_modules`,
    `  cp -a "$node_modules_target" ${quotedBuildDir}/node_modules`,
    "fi",
    `test -d ${quotedBuildDir}`,
  ].join("\n");
}

/**
 * Runtime-only image. `npm run build` already ran in the sandbox, so the remote
 * builder only unpacks the compiled frontend and backend.
 */
export function generateDockerfile(bundleName: string): string {
  return `FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S -g 1001 app && adduser -S -u 1001 -G app app && mkdir -p /data/pgdata && chown -R app:app /data
ADD --chown=app:app ${bundleName} ./
USER app
EXPOSE 3000
CMD ["node", "backend/dist/index.js"]
`;
}

export async function prebuildInSandbox(sandbox: Sandbox, workDir: string, send: SseSend): Promise<void> {
  send({ log: "[deploy] Prebuilding generated app inside sandbox (npm run build)...\n" });
  // Stream every line live — piping to `tail -50` buffers until the child
  // exits, making the client stare at a 30-second "frozen" phase.
  // `onStdout` forwards chunks as they arrive so the UI gets build progress
  // ticks in real time.
  let stdoutBuf = "";
  let stderrBuf = "";
  let exitCode = 0;
  try {
    const res = await sandbox.commands.run(`cd ${workDir} && npm run build`, {
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
      background: false,
      onStdout: (chunk: string) => {
        stdoutBuf += chunk;
        send({ log: chunk });
      },
      onStderr: (chunk: string) => {
        stderrBuf += chunk;
        send({ log: chunk });
      },
    });
    exitCode = res.exitCode ?? 0;
  } catch (err: any) {
    if (err && typeof err.exitCode === "number") {
      exitCode = err.exitCode;
      if (err.stdout) stdoutBuf += err.stdout;
      if (err.stderr) stderrBuf += err.stderr;
    } else {
      throw err;
    }
  }
  if (exitCode !== 0) {
    const tail = (stderrBuf || stdoutBuf).slice(-1500);
    throw new Error(`npm run build failed (exit ${exitCode})\n${tail}`);
  }
  send({ log: "[deploy] npm run build finished; verifying compiled frontend and backend...\n" });
  const verify = await runCaptured(
    sandbox,
    `test -f ${workDir}/backend/dist/index.js && test -f ${workDir}/frontend/dist/index.html && echo OK || echo MISSING`,
    {
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
    }
  );
  if ((verify.stdout || "").trim() !== "OK") {
    throw new Error("npm run build succeeded but backend/dist/index.js or frontend/dist/index.html is missing.");
  }
  send({ log: "[deploy] prebuild succeeded; frontend/dist and backend/dist are ready\n" });
}

export function generateFlyToml(appName: string, region: string): string {
  return `app = "${appName}"
primary_region = "${region}"

[build]

[env]
  PORT = "3000"
  NODE_ENV = "production"
  DATABASE_URL = "${WEB_APP_DATABASE_URL}"

[http_service]
  internal_port = 3000
  force_https = true
  # PGlite writes to a local Fly volume. Keep exactly one machine active so
  # two Node processes never open the same embedded DB concurrently.
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 0
  processes = ["app"]

  [[http_service.checks]]
    grace_period = "20s"
    interval = "10s"
    method = "GET"
    path = "/"
    timeout = "5s"

[[vm]]
  memory = "${WEB_APP_MEMORY_MB}mb"
  cpu_kind = "shared"
  cpus = 1

[[mounts]]
  source = "${WEB_APP_DATA_VOLUME}"
  destination = "/data"
`;
}
