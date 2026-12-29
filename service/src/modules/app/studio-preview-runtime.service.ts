import { installationId, recentEvidence } from "./gates/dependency-state";
import { localStage } from "./local-stage";
import { runCaptured, shellEscape, type SseSend } from "@/lib/app-runtime";
import { BROWSER_DELIVERY_RUNNER_PATH } from "@/lib/browser-delivery-gate";
import { markSessionStateIfCurrent, setPrebuildPassedIfCurrent, type SessionRecord } from "@/lib/e2b-sessions";
import { getRuntimeRedis } from "@/lib/runtime-redis";
import { Injectable } from "@nestjs/common";
import { Sandbox } from "e2b";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { BROWSER_DELIVERY_GATE_SOURCE } from "./browser-delivery-gate-source";
import { DATA_RUNTIME_SOURCE } from "./preview/data-runtime";
import { PREVIEW_PROXY_PATH, PREVIEW_PROXY_SOURCE } from "./preview-proxy-source";
import { waitForStudioPreviewReadiness } from "./studio-preview-readiness";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "./studio-sandbox-lifetime";
import { previewLaunch } from "./preview/launch";
import { PREVIEW_PROCESSES, PREVIEW_STOP_COMMAND } from "./studio-turn-support";
import { PREVIEW_LOG_PATH } from "./preview-proxy-source";

/** Keeps the dev server, dependencies and proxy inside one sandbox healthy. */
@Injectable()
export class StudioPreviewRuntimeService {
  constructor(
    @InjectPinoLogger(StudioPreviewRuntimeService.name)
    private readonly log: PinoLogger
  ) {}

  public deployLockKey(sessionId: string): string {
    return `atoms:app-deploy:${sessionId}`;
  }

  public async releaseRedisLock(key: string, token: string): Promise<void> {
    const redis = getRuntimeRedis();
    const current = await redis.get(key).catch(() => null);
    if (current === token) {
      await redis.del(key).catch(() => {});
    }
  }

  public deployPreviewPausedKey(sessionId: string): string {
    return `atoms:app-deploy-preview-paused:${sessionId}`;
  }

  public async pausePreviewServerForPublishBuild(sandbox: Sandbox, sessionId: string, workDir: string, send: SseSend): Promise<boolean> {
    const result = await sandbox.commands.run(
      `bash -lc 'if pgrep -f "${PREVIEW_PROCESSES}" >/dev/null; then ` +
        PREVIEW_STOP_COMMAND +
        "echo PAUSED; " +
        "else echo NOT_RUNNING; fi'",
      {
        cwd: workDir,
        timeoutMs: 10_000,
        requestTimeoutMs: 15_000,
      }
    );
    const paused = (result.stdout || "").includes("PAUSED");
    if (paused) {
      await getRuntimeRedis()
        .set(this.deployPreviewPausedKey(sessionId), JSON.stringify({ workDir, pausedAt: Date.now() }), "PX", E2B_MAX_TIMEOUT_MS)
        .catch(() => {});
      send({
        phase: "pausing-preview",
        message: "Pausing live preview during production build to avoid sandbox memory pressure...",
      });
    }
    return paused;
  }

  public async restartPreviewServerAfterPublishBuild(sandbox: Sandbox, sessionId: string, workDir: string, phase: "bootstrap" | "delivery" = "delivery"): Promise<void> {
    const { legacy, command } = await previewLaunch(sandbox, workDir);
    const cache = legacy ? ".next" : "frontend/dist backend/dist";
    await sandbox.commands.run(
      "bash -lc '" + PREVIEW_STOP_COMMAND + "sleep 1; " + `rm -rf ${cache} ${PREVIEW_LOG_PATH}` + "'",
      {
        cwd: workDir,
        timeoutMs: 15_000,
        requestTimeoutMs: 20_000,
      }
    );
    await sandbox.commands.run(`rm -f ${PREVIEW_LOG_PATH}`, {
      cwd: workDir,
      timeoutMs: 10_000,
      requestTimeoutMs: 15_000,
    });
    if (!legacy) await this.installPreviewProxyRuntime(sandbox);
    await sandbox.commands.run(command, {
      cwd: workDir,
      background: true,
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: 30_000,
      envs: {
        DATABASE_URL: `pglite://${workDir}/pgdata`,
        NEXT_TELEMETRY_DISABLED: "1",
      },
    });
    const deadline = Date.now() + 60_000;
    const previewReadiness = await waitForStudioPreviewReadiness(sandbox, {
      attempts: 60,
      isCancellationRequested: () => Date.now() > deadline,
      portAttempts: 1,
      retryDelayMs: 1_000,
      rejectDefaultScaffold: true,
    });
    // During initial dependency installation there is no generated app yet.
    // A healthy template proves transport only. All delivery probes stay strict.
    const templateReady = phase === "bootstrap" && previewReadiness.status === "default-scaffold";
    if (previewReadiness.status !== "ready" && !templateReady) {
      const log = await sandbox.commands
        .run(`tail -n 80 ${PREVIEW_LOG_PATH} 2>/dev/null || echo '(no log)'`, {
          cwd: workDir,
          timeoutMs: 5_000,
          requestTimeoutMs: 15_000,
        })
        .catch(() => null);
      throw new Error(
        `Preview dev server did not become HTTP-ready after restart (${previewReadiness.status}).\n${(log?.stdout || log?.stderr || "").slice(-2000)}`
      );
    }
    await getRuntimeRedis()
      .del(this.deployPreviewPausedKey(sessionId))
      .catch(() => {});
  }

  public async restorePreviewIfDeployIdle(session: SessionRecord, sandbox: Sandbox): Promise<boolean> {
    const redis = getRuntimeRedis();
    const paused = await redis.exists(this.deployPreviewPausedKey(session.sessionId)).catch(() => 0);
    if (!paused) return false;
    // The build owner restarts preview. A status poll between build processes
    // must never restart the server or release another request's publish lock.
    if (await redis.exists(this.deployLockKey(session.sessionId)).catch(() => 1)) return true;

    const running = await sandbox.commands.run(
      "bash -lc 'if pgrep -f \"[n]ext build|[n]pm run build|[f]ly deploy|[f]lyctl\" >/dev/null; then echo RUNNING; else echo IDLE; fi'",
      {
        cwd: session.workDir,
        timeoutMs: 8_000,
        requestTimeoutMs: 12_000,
      }
    );
    if ((running.stdout || "").includes("RUNNING")) {
      return true;
    }

    await this.restartPreviewServerAfterPublishBuild(sandbox, session.sessionId, session.workDir).catch((error) => {
      this.log.warn(
        {
          sid: session.sessionId,
          err: error instanceof Error ? error.message : String(error),
        },
        "failed to recover preview after interrupted deploy"
      );
    });
    await markSessionStateIfCurrent(session.sessionId, "active", session.sandboxId).catch(() => false);
    return false;
  }

  private normalizePackageSection(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, depValue]) => typeof depValue === "string")
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, depValue]) => [name, depValue as string])
    );
  }

  private buildDependencyFingerprint(packageJsonText: string): string | undefined {
    try {
      const parsed = JSON.parse(packageJsonText) as Record<string, unknown>;
      return JSON.stringify({
        dependencies: this.normalizePackageSection(parsed.dependencies),
        devDependencies: this.normalizePackageSection(parsed.devDependencies),
        peerDependencies: this.normalizePackageSection(parsed.peerDependencies),
        optionalDependencies: this.normalizePackageSection(parsed.optionalDependencies),
        overrides: this.normalizePackageSection(parsed.overrides),
      });
    } catch {
      return undefined;
    }
  }

  private async readDependencyFingerprint(sandbox: Sandbox, workDir: string): Promise<string | undefined> {
    try {
      const packageJsonRaw = await sandbox.files.read(`${workDir}/package.json`);
      const packageJsonText = typeof packageJsonRaw === "string" ? packageJsonRaw : "";
      return this.buildDependencyFingerprint(packageJsonText);
    } catch {
      return undefined;
    }
  }

  private readonly installations = recentEvidence<string>();

  public async refreshSessionDependencyFingerprint(sandbox: Sandbox, session: SessionRecord): Promise<void> {
    const workDir = session.workDir ?? "/home/user/app";
    const id = await installationId(sandbox, workDir);
    this.installations.set(session, id);
    session.syncedDependencyFingerprint = id ?? await this.readDependencyFingerprint(sandbox, workDir);
  }

  // On a worker restart, validate an already running tree before the model can
  // edit anything. After editing we still compare every installed fingerprint.
  public async inspectReconnectedDependencies(sandbox: Sandbox, session: SessionRecord) {
    if (session.syncedDependencyFingerprint || this.installations.get(session)) return;
    const id = await installationId(sandbox, session.workDir, undefined, true);
    if (!id) return;
    session.syncedDependencyFingerprint = id;
    void localStage(session.buildSessionId ?? session.sessionId, "dependencies-cold-validated", 0);
  }

  public async syncDependenciesForManifestChange(sandbox: Sandbox, session: SessionRecord, send: SseSend, phase: "bootstrap" | "delivery" = "delivery"): Promise<void> {
    const workDir = session.workDir ?? "/home/user/app";
    const measure = async <T>(name: string, fn: () => Promise<T>) => {
      const start = performance.now();
      try { return await fn(); }
      finally { void localStage(session.buildSessionId ?? session.sessionId, name, Math.round(performance.now() - start)); }
    };
    let invalidTree = false;
    const id = await measure("dependencies-inspect", () => installationId(sandbox, workDir, reason => {
      invalidTree = ["lock", "installed-lock", "package", "version", "external-link", "tree"].includes(reason);
      void localStage(session.buildSessionId ?? session.sessionId, "dependencies-miss-" + reason, 0);
    }));
    const previous = session.syncedDependencyFingerprint ?? this.installations.get(session);
    if (id && id !== previous) {
      void localStage(session.buildSessionId ?? session.sessionId, previous ? "dependencies-miss-changed" : "dependencies-miss-cold", 0);
    }
    if (id && previous === id) {
      session.syncedDependencyFingerprint = id;
      void localStage(session.buildSessionId ?? session.sessionId, "dependencies-reused", 0);
      return;
    }
    if (!id && !invalidTree) {
      // Preserve the legacy fallback for unsupported layouts and unavailable
      // probes. A known invalid installation must never pass on manifest alone.
      const manifest = await this.readDependencyFingerprint(sandbox, workDir);
      if (!manifest || session.syncedDependencyFingerprint === manifest) {
        session.syncedDependencyFingerprint = manifest;
        return;
      }
    }
    this.installations.set(session, undefined);
    session.syncedDependencyFingerprint = undefined;
    send({ phase: "installing-deps", message: "Syncing npm dependencies..." });
    session.prebuildPassed = undefined;
    await setPrebuildPassedIfCurrent(session.sessionId, session.sandboxId, undefined);
    const install = await measure("dependencies-install", () => runCaptured(sandbox, "npm install --no-audit --no-fund --legacy-peer-deps", {
      cwd: workDir, timeoutMs: E2B_MAX_TIMEOUT_MS, requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
    }));
    if (install.stdout) send({ log: install.stdout.slice(-1500) });
    if (install.stderr) send({ log: install.stderr.slice(-1000) });
    if (install.exitCode !== 0) {
      throw new Error(`npm install failed after package.json changed (exit ${install.exitCode})\n${(install.stderr || install.stdout || "").slice(-1200)}`);
    }
    send({ phase: "starting-preview", message: "Restarting preview after dependency sync..." });
    await measure("dependencies-restart", () => this.restartPreviewServerAfterPublishBuild(sandbox, session.sessionId, workDir, phase));
    await this.refreshSessionDependencyFingerprint(sandbox, session);
  }

  /**
   * Install the platform-owned preview transport outside the generated project.
   *
   * E2B rejects a subset of Next.js dev chunks when Chromium requests them
   * with an Origin header. Next adds `crossorigin=""` to client-entry scripts,
   * which turns an otherwise same-origin classic script request into that
   * rejected request. The proxy keeps Next private on 3001 and exposes 3000
   * after removing empty crossorigin attributes in HTML responses. A preview-only
   * stylesheet also hides Next developer UI without disabling HMR or diagnostics.
   * It also translates the public E2B Host/Origin to Next's private origin for
   * HTTP and HMR WebSocket traffic, preventing Next's dev-origin guard from
   * forcing an endless browser reload loop.
   * Keeping this file outside workDir prevents snapshots and agent edits from
   * overwriting a platform runtime invariant.
   */
  public async installPreviewProxyRuntime(sandbox: Sandbox): Promise<void> {
    await sandbox.commands.run("mkdir -p /home/user/.atoms", {
      timeoutMs: 10_000,
      requestTimeoutMs: 15_000,
    });
    await sandbox.files.write("/home/user/.atoms/data-runtime.mjs", DATA_RUNTIME_SOURCE);
    await sandbox.files.write(PREVIEW_PROXY_PATH, PREVIEW_PROXY_SOURCE);
    await sandbox.files.write(BROWSER_DELIVERY_RUNNER_PATH, BROWSER_DELIVERY_GATE_SOURCE);
  }

  /**
   * Guardrail against missing dependency installs in generated code.
   * Scan the preview log for unresolved package imports, install the
   * missing packages, then re-scan (max two rounds).
   */
  public async autoInstallMissingDepsFromNextLog(sandbox: Sandbox, session: SessionRecord, send: SseSend): Promise<void> {
    const extractMissing = async (): Promise<string[]> => {
      // Read a bounded tail once. A missing log or a transport timeout is
      // not a failed build: the mandatory fresh render and type checks follow.
      const res = await sandbox.commands.run(
        "tail -c 65536 " + shellEscape(PREVIEW_LOG_PATH),
        { cwd: session.workDir, timeoutMs: 3_000, requestTimeoutMs: 5_000 }
      ).catch(() => null);
      if (!res || res.exitCode !== 0) return [];
      const specs = Array.from((res.stdout || "").matchAll(/(?:Can't resolve|Failed to resolve import) ["']([^"'\\\r\n]+)["']/g), match => match[1]);
      const toPkg = (spec: string): string => {
        if (spec.startsWith("@")) {
          const parts = spec.split("/");
          return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
        }
        return spec.split("/")[0] || spec;
      };
      const skip = (spec: string): boolean =>
        spec.startsWith(".") ||
        spec.startsWith("/") ||
        spec.startsWith("@/") ||
        spec.startsWith("~/") ||
        spec.startsWith("node:") ||
        spec.startsWith("next/") ||
        spec.startsWith("vite/") ||
        spec.startsWith("@vitejs/") ||
        spec.startsWith("@atoms-demo/") ||
        spec.startsWith("#");
      const pkgs = Array.from(
        new Set(
          specs
            .filter((s) => !skip(s))
            .map(toPkg)
            .filter(pkg => /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(pkg))
        )
      );
      return pkgs;
    };

    for (let round = 0; round < 2; round++) {
      const pkgs = await extractMissing();
      if (pkgs.length === 0) return;
      send({
        phase: "installing-deps",
        message: `Auto-installing missing npm deps in ${session.workDir}: ${pkgs.join(", ")}`,
      });
      const cmd = `npm install --no-audit --no-fund --legacy-peer-deps ` + pkgs.map((p) => shellEscape(p)).join(" ");
      const install = await runCaptured(sandbox, cmd, {
        cwd: session.workDir,
        timeoutMs: E2B_MAX_TIMEOUT_MS,
        requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
      });
      if (install.stdout) send({ log: install.stdout.slice(-1500) });
      if (install.stderr) send({ log: install.stderr.slice(-1000) });
      if (install.exitCode !== 0) {
        send({
          log: `⚠ Auto-install failed (exit ${install.exitCode}) for: ${pkgs.join(", ")}\n`,
        });
        return;
      }
    }
  }
}
