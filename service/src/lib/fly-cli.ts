import { capacityDenied, capacityMessage } from "@/modules/app/publish/capacity";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import type { Sandbox } from "e2b";
import { runCaptured, type SseSend } from "./app-runtime";
import { generateDockerfile, generateFlyToml, WEB_APP_DATA_VOLUME, WEB_APP_DATA_VOLUME_SIZE_GB } from "./fly-deploy";

/** Largest compiled app the service will relay from a sandbox to Fly. */
const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 2 * 60 * 1000;
const DEPLOY_TIMEOUT_MS = 15 * 60 * 1000;
const BUNDLE_NAME = "app.tar.gz";

export interface FlyResult {
  exitCode: number;
  output: string;
}

export interface FlyCli {
  run(args: string[], options?: { cwd?: string; timeoutMs?: number; onOutput?: (chunk: string) => void; signal?: AbortSignal }): Promise<FlyResult>;
}

/**
 * Runs flyctl next to the service, never inside a sandbox: sandboxes execute
 * generated code, and anything there could read the token from the process table.
 */
export function createFlyCli(token: string, binary = process.env.FLYCTL_PATH?.trim() || "flyctl"): FlyCli {
  return {
    run(args, { cwd, timeoutMs = COMMAND_TIMEOUT_MS, onOutput, signal } = {}) {
      return new Promise((resolve, reject) => {
        const child = spawn(binary, args, {
          cwd,
          signal,
          timeout: timeoutMs,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: process.env.PATH,
            HOME: process.env.FLY_HOME ?? tmpdir(),
            FLY_API_TOKEN: token,
            FLY_NO_UPDATE_CHECK: "1",
            NO_COLOR: "1",
          },
        });
        let output = "";
        const collect = (chunk: Buffer) => {
          const text = chunk.toString("utf8").replaceAll(token, "[REDACTED]");
          output = (output + text).slice(-200_000);
          onOutput?.(text);
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        child.once("error", (error: NodeJS.ErrnoException) =>
          reject(error.code === "ENOENT" ? new Error("flyctl is not installed on the service, so the app cannot be published.") : error)
        );
        child.once("close", (code) => resolve({ exitCode: code ?? 1, output }));
      });
    },
  };
}

// npm records the installed dependency graph here, including optional/platform
// packages. Omit only dev-only paths. A missing lock keeps the full install.
export function runtimeArchiveCommand(archive: string): string {
  const exclusions = String.raw`
    let packages;
    try { packages = require("./node_modules/.package-lock.json").packages; } catch {}
    for (const [path, entry] of Object.entries(packages || {})) {
      if (entry?.dev === true && /^node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(path))
        console.log("./" + path);
    }
  `;
  return `node -e '${exclusions}' | tar -czf '${archive.replace(/'/g, "'\\''")}' ` +
    "--exclude-from=/dev/stdin --exclude='pgdata' --exclude='frontend/src' --exclude='backend/src' " +
    "--exclude='.env' --exclude='.env.*' --exclude='.npmrc' --exclude='.git' --exclude='node_modules/.vite' .";
}

/**
 * Builds the Docker context on the service. The sandbox archive stays packed:
 * Docker unpacks it in the remote builder, so untrusted paths never touch this host.
 */
export async function createFlyBuildContext(sandbox: Sandbox, publishDir: string, appName: string, region: string, onPacked?: () => void): Promise<string> {
  const remoteArchive = `${publishDir}.tar.gz`;
  const packed = await runCaptured(
    sandbox,
    `cd '${publishDir}' && test -f backend/dist/index.js && test -f frontend/dist/index.html && ` +
      runtimeArchiveCommand(remoteArchive),
    { timeoutMs: COMMAND_TIMEOUT_MS, requestTimeoutMs: COMMAND_TIMEOUT_MS }
  );
  if (packed.exitCode !== 0) throw new Error(`Failed to pack the application: ${(packed.stderr || packed.stdout).slice(-400)}`);

  onPacked?.();
  const context = await mkdtemp(path.join(tmpdir(), "atoms-publish-"));
  try {
    const source = (await sandbox.files.read(remoteArchive, { format: "stream" })) as unknown as ReadableStream<Uint8Array>;
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        done(received > MAX_BUNDLE_BYTES ? new Error("The application is larger than 200 MB and cannot be published.") : null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(source), limit, createWriteStream(path.join(context, BUNDLE_NAME)));
    await writeFile(path.join(context, "Dockerfile"), generateDockerfile(BUNDLE_NAME));
    await writeFile(path.join(context, "fly.toml"), generateFlyToml(appName, region));
    return context;
  } catch (error) {
    await rm(context, { recursive: true, force: true });
    throw error;
  }
}

function parseList(output: string): Array<Record<string, unknown>> {
  const start = output.indexOf("[");
  const end = output.lastIndexOf("]");
  if (start < 0 || end < start) return [];
  try {
    const items = JSON.parse(output.slice(start, end + 1)) as unknown;
    return Array.isArray(items) ? items.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object") : [];
  } catch {
    return [];
  }
}

async function runOrThrow(fly: FlyCli, args: string[], what: string, signal?: AbortSignal): Promise<FlyResult> {
  const result = await fly.run(args, { signal });
  if (result.exitCode !== 0) throw new Error(`Failed to ${what}: ${result.output.trim().slice(-400)}`);
  return result;
}

export async function ensureFlyApp(fly: FlyCli, appName: string, org: string, signal?: AbortSignal): Promise<"created" | "existing"> {
  const created = await fly.run(["apps", "create", appName, "--org", org], { signal });
  if (created.exitCode === 0) return "created";
  // A cancelled first publish leaves the app behind; it can be reused only if this org owns it.
  const owned = await fly.run(["status", "--app", appName, "--json"], { signal });
  if (owned.exitCode !== 0) throw new Error(`Failed to create the Fly app: ${created.output.trim().slice(-400)}`);
  return "existing";
}

/** Without a public address the app would only be reachable inside the Fly network. */
export async function ensurePublicAddresses(fly: FlyCli, appName: string, signal?: AbortSignal): Promise<void> {
  const list = await runOrThrow(fly, ["ips", "list", "--app", appName, "--json"], "read Fly addresses", signal);
  const types = parseList(list.output).map((item) => String(item.Type ?? item.type ?? "").toLowerCase());
  if (!types.some((type) => type === "v4" || type === "shared_v4")) {
    await runOrThrow(fly, ["ips", "allocate-v4", "--shared", "--app", appName], "allocate Fly addresses", signal);
  }
  if (!types.includes("v6")) await runOrThrow(fly, ["ips", "allocate-v6", "--app", appName], "allocate Fly addresses", signal);
}

/** Re-deploys keep the volume that already holds the published app's data. */
export async function ensureDataVolume(fly: FlyCli, appName: string, region: string, signal?: AbortSignal): Promise<void> {
  const list = await runOrThrow(fly, ["volumes", "list", "--app", appName, "--json"], "list data volumes", signal);
  const exists = parseList(list.output).some(
    (volume) => volume.name === WEB_APP_DATA_VOLUME && volume.region === region && !/destroy/i.test(String(volume.state ?? ""))
  );
  if (exists) return;
  await runOrThrow(
    fly,
    ["volumes", "create", WEB_APP_DATA_VOLUME, "--size", String(WEB_APP_DATA_VOLUME_SIZE_GB), "--region", region, "--app", appName, "--yes"],
    "create the data volume",
    signal
  );
}

export async function deployToFly(fly: FlyCli, appName: string, context: string, send: SseSend, signal?: AbortSignal): Promise<void> {
  send({ log: "[deploy] Publishing the app…\n" });
  const result = await fly.run(["deploy", "--remote-only", "--app", appName, "--ha=false", "--now", "--strategy", "rolling"], {
    cwd: context,
    timeoutMs: DEPLOY_TIMEOUT_MS,
    signal,
  });
  if (result.exitCode !== 0 && capacityDenied(result.output)) throw new Error(capacityMessage);
  if (result.exitCode !== 0) throw new Error(`Fly deploy failed: ${result.output.trim().slice(-600)}`);
}
