import { isLegacyOrangeScaffoldFingerprint, sourceContainsTransientScaffoldMarker } from "./studio-source-authority";

export interface StudioPreviewCommandResult {
  stdout?: string;
}

export interface StudioPreviewSandbox {
  commands: {
    run(command: string, options: { timeoutMs: number; requestTimeoutMs: number }): Promise<StudioPreviewCommandResult>;
  };
}

export type StudioPreviewReadiness =
  | { status: "ready"; httpStatus: number; rootHtml: string }
  | { status: "port-closed" }
  | { status: "http-error"; httpStatus: number | null; rootHtml: string }
  | { status: "corrupt-preview-runtime"; httpStatus: number | null; rootHtml: string }
  | { status: "starting-preview"; httpStatus: number | null; rootHtml: string }
  | { status: "default-scaffold"; httpStatus: 200; rootHtml: string };

export interface StudioPreviewReadinessOptions {
  waitForFirstApi?: boolean;
  rejectDefaultScaffold?: boolean;
  portAttempts?: number;
  probeHttpDirectly?: boolean;
  retryDelayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
}

export interface WaitForStudioPreviewReadinessOptions extends StudioPreviewReadinessOptions {
  attempts?: number;
  isCancellationRequested?: () => boolean | Promise<boolean>;
}

// Only the pristine Hono starter exposes health but no business routes. Check
// both entrypoints inside the existing sandbox probe, without fetching app data.
const FIRST_API_PENDING = `
  elif sha256sum backend/src/routes.ts 2>/dev/null | grep -q "^c2ef1f263b406f2d448ce415d0f8a1afa328b5eaff76ced5a073912bee592407 " &&
       sha256sum backend/src/index.ts 2>/dev/null | grep -q "^88a4a32bfc309cd219cfdd43bd05918ad43070dbaf86f54aa453695ea1ee1698 " &&
       grep -rhoIE --include="*.ts" --include="*.tsx" --include="*.js" --include="*.jsx" --include="*.svelte" --include="*.vue" "/api/[a-zA-Z0-9_-]+" frontend/src | grep -qvx "/api/health"; then
    echo DEFAULT_SCAFFOLD`;

const HTTP_STATUS_MARKER = "__ATOMS_HTTP_STATUS__=";
const DEFAULT_PORT_ATTEMPTS = 2;
const DEFAULT_RETRY_DELAY_MS = 800;

const PORT_PROBE_COMMAND = `bash -c '(exec 3<>/dev/tcp/localhost/3000) 2>/dev/null && echo OPEN || echo CLOSED'`;
const ROOT_HTTP_PROBE_COMMAND = `bash -c 'body=$(mktemp); status=$(curl -sS --max-time 6 -o "$body" -w "%{http_code}" http://localhost:3000/); printf "${HTTP_STATUS_MARKER}%s\\n" "$status"; head -c 131072 "$body"; rm -f "$body"'`;

function parseHttpProbe(stdout: string): { httpStatus: number | null; rootHtml: string } {
  const markerIndex = stdout.indexOf(HTTP_STATUS_MARKER);
  if (markerIndex < 0) return { httpStatus: null, rootHtml: stdout };
  const statusStart = markerIndex + HTTP_STATUS_MARKER.length;
  const lineEnd = stdout.indexOf("\n", statusStart);
  const rawStatus = stdout.slice(statusStart, lineEnd < 0 ? undefined : lineEnd).trim();
  const parsedStatus = Number(rawStatus);
  return {
    httpStatus: Number.isInteger(parsedStatus) && parsedStatus >= 100 && parsedStatus <= 599 ? parsedStatus : null,
    rootHtml: lineEnd < 0 ? "" : stdout.slice(lineEnd + 1),
  };
}

function looksLikeCorruptPreviewRuntime(rootHtml: string): boolean {
  const html = rootHtml.toLowerCase();
  return html.includes("failed to resolve import") || html.includes("internal server error") || html.includes("[plugin:vite");
}

function looksLikePreviewStarting(rootHtml: string): boolean {
  return /Preview is starting/i.test(rootHtml);
}

function looksLikeDefaultScaffold(rootHtml: string): boolean {
  return sourceContainsTransientScaffoldMarker({ renderedHtml: rootHtml }) || isLegacyOrangeScaffoldFingerprint({ renderedHtml: rootHtml });
}

/**
 * Authoritative service-side Preview readiness probe.
 *
 * TCP accept is necessary but not sufficient: the Preview is ready only when
 * the generated app serves a successful, non-corrupt and (when required) non-scaffold root.
 */
export async function verifyStudioPreviewReadiness(
  sandbox: StudioPreviewSandbox,
  options: StudioPreviewReadinessOptions = {}
): Promise<StudioPreviewReadiness> {
  const attempts = Math.max(1, options.portAttempts ?? DEFAULT_PORT_ATTEMPTS);
  const sleep = options.sleep ?? ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
  // On a fresh VM, let curl wait locally for bind to avoid an extra remote
  // TCP round trip per attempt. Keep the same HTTP and HTML checks below.
  let portOpen = options.probeHttpDirectly === true;
  for (let attempt = 0; !portOpen && attempt < attempts; attempt += 1) {
    const result = await sandbox.commands.run(PORT_PROBE_COMMAND, {
      timeoutMs: 4_000,
      requestTimeoutMs: 8_000,
    });
    if ((result.stdout ?? "").trim() === "OPEN") {
      portOpen = true;
      break;
    }
    if (attempt + 1 < attempts) await sleep(options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  }
  if (!portOpen) return { status: "port-closed" };

  const command = options.probeHttpDirectly
    ? ROOT_HTTP_PROBE_COMMAND.replace("curl -sS", "curl -sS --retry 1 --retry-connrefused")
    : ROOT_HTTP_PROBE_COMMAND;
  const page = await sandbox.commands.run(command, {
    timeoutMs: 8_000,
    requestTimeoutMs: 12_000,
  });
  const { httpStatus, rootHtml } = parseHttpProbe(page.stdout ?? "");
  if (looksLikeCorruptPreviewRuntime(rootHtml)) {
    return { status: "corrupt-preview-runtime", httpStatus, rootHtml };
  }
  if (looksLikePreviewStarting(rootHtml)) {
    return { status: "starting-preview", httpStatus, rootHtml };
  }
  if (httpStatus === null || (httpStatus !== 200 && (httpStatus < 300 || httpStatus >= 400))) {
    return { status: "http-error", httpStatus, rootHtml };
  }
  if (httpStatus === 200 && options.rejectDefaultScaffold) {
    if (looksLikeDefaultScaffold(rootHtml)) {
      return { status: "default-scaffold", httpStatus: 200, rootHtml };
    }
    const source = await sandbox.commands.run(
      `bash -lc 'cd /home/user/app || exit 0
  if grep -q ATOMS_TRANSIENT_SCAFFOLD_V1 frontend/src/App.tsx frontend/src/render.js frontend/src/App.svelte frontend/src/App.vue frontend/src/app.component.ts 2>/dev/null; then
    echo DEFAULT_SCAFFOLD${options.waitForFirstApi ? FIRST_API_PENDING : ""}
  fi'`,
      { timeoutMs: 4_000, requestTimeoutMs: 8_000 }
    );
    if ((source.stdout ?? "").includes("DEFAULT_SCAFFOLD")) {
      return { status: "default-scaffold", httpStatus: 200, rootHtml };
    }
  }
  return { status: "ready", httpStatus, rootHtml };
}

function previewWaitAborted(): Error {
  const error = new Error("Studio Preview readiness wait was cancelled.");
  error.name = "AbortError";
  return error;
}

/**
 * Retry the authoritative full Preview probe. Callers must not retry only the
 * TCP check: Vite can accept connections while still compiling or serving an
 * error document.
 */
export async function waitForStudioPreviewReadiness(
  sandbox: StudioPreviewSandbox,
  options: WaitForStudioPreviewReadinessOptions = {}
): Promise<StudioPreviewReadiness> {
  const attempts = Math.max(1, options.attempts ?? 60);
  const sleep = options.sleep ?? ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
  let last: StudioPreviewReadiness = { status: "port-closed" };

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (options.isCancellationRequested && (await options.isCancellationRequested())) throw previewWaitAborted();
    last = await verifyStudioPreviewReadiness(sandbox, {
      waitForFirstApi: options.waitForFirstApi,
      rejectDefaultScaffold: options.rejectDefaultScaffold,
      portAttempts: options.portAttempts ?? 1,
      probeHttpDirectly: options.probeHttpDirectly,
      retryDelayMs: options.retryDelayMs,
      sleep,
    });
    if (last.status === "ready") return last;
    if (last.status === "default-scaffold") return last;
    if (attempt + 1 < attempts) await sleep(options.retryDelayMs ?? 1_000);
  }

  if (options.isCancellationRequested && (await options.isCancellationRequested())) throw previewWaitAborted();
  return last;
}
