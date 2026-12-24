import { runCaptured, type AppRuntimeEnv, type SseSend } from "@/lib/app-runtime";
import { runClaudeAgentLoop } from "@/lib/claude-sdk-runner";
import { markSessionStateIfCurrent, setPrebuildPassedIfCurrent, type SessionRecord } from "@/lib/e2b-sessions";
import { buildIsolatedDeployCopyCommand, prebuildInSandbox } from "@/lib/fly-deploy";
import { Sandbox } from "e2b";
import { STUDIO_SANDBOX_LEASE_MS as E2B_MAX_TIMEOUT_MS } from "../studio-sandbox-lifetime";
import { type StudioPublishResources } from "./resources";

export async function ensurePublishReady(
  resources: StudioPublishResources,
  sandbox: Sandbox,
  session: SessionRecord,
  env: AppRuntimeEnv,
  send: SseSend,
  signal: AbortSignal
): Promise<string> {
  const workDir = session.workDir ?? "/home/user/app";
  // Use an isolated copy so npm run build never touches the live preview.
  const buildDir = `/tmp/atoms-deploy-${session.sessionId.replace(/[^a-z0-9]/gi, "")}`;
  const maxAutoFixAttempts = 2;

  let keepBuildDir = false;
  const previewWasPaused = await resources.runtime.pausePreviewServerForPublishBuild(sandbox, session.sessionId, workDir, send);
  try {
    for (let attempt = 0; attempt <= maxAutoFixAttempts; attempt++) {
      await resources.runtime.syncDependenciesForManifestChange(sandbox, session, send);
      // Sync isolated copy with the latest workDir (re-sync on each retry so
      // auto-fix changes to workDir are included).
      // node_modules must be a REAL directory in the build copy — not a
      // symlink. If it were a symlink (e.g. ln -s workDir/node_modules),
      // Next.js's file tracer resolves the symlink and writes
      //   standalone/node_modules → /home/user/app/node_modules  (absolute)
      // into the standalone output. Docker COPY preserves that symlink
      // verbatim, so the container ends up with a dangling pointer and
      // every `require('next')` fails with MODULE_NOT_FOUND at boot.
      // The copy helper materializes only a root node_modules symlink while
      // preserving package-manager symlinks inside node_modules/.bin.
      send({
        phase: "copying-source",
        message: "Preparing the build directory…",
      });
      const copy = await runCaptured(sandbox, buildIsolatedDeployCopyCommand(workDir, buildDir), {
        timeoutMs: E2B_MAX_TIMEOUT_MS,
        requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
      });
      if (copy.stdout) send({ log: copy.stdout.slice(-1000) });
      if (copy.stderr) send({ log: copy.stderr.slice(-1500) });
      if (copy.exitCode !== 0) {
        throw new Error(`Failed to prepare isolated deploy workspace (exit ${copy.exitCode}).\n${(copy.stderr || copy.stdout || "").slice(-1500)}`);
      }

      const phase = attempt === 0 ? "publish-checking" : "publish-rechecking";
      const message = attempt === 0 ? "Running pre-publish checks…" : `Rechecking (${attempt}/${maxAutoFixAttempts})…`;
      send({ phase, message });

      try {
        send({
          phase: "prebuilding",
          message: "Building the app…",
        });
        await prebuildInSandbox(sandbox, buildDir, send);
        // Keep the production build artifacts inside the isolated deploy dir.
        // The caller will point flyctl at buildDir directly and delete it after
        // deploy finishes, so the live preview's workDir stays untouched.
        send({ phase: "publish-checks-passed", message: "Pre-publish checks passed" });
        keepBuildDir = true;
        return buildDir;
      } catch (error) {
        // Cancelling kills the build; that must not start a paid repair run.
        if (signal.aborted) throw error;
        const issueSummary = summarizePublishIssue(resources, error);
        send({ log: `[deploy] publish check failed: ${issueSummary}\n` });

        if (attempt >= maxAutoFixAttempts) {
          throw new Error(`Publish blocked: the app still failed to compile after ${maxAutoFixAttempts} repair attempts.\n${issueSummary}`);
        }

        send({
          phase: "publish-auto-fixing",
          message: `Build failed. Repairing automatically (${attempt + 1}/${maxAutoFixAttempts})…`,
        });
        // Auto-fix patches the REAL workDir so fixes are persisted.
        await runPublishAutoFix(resources, sandbox, session, env, issueSummary, send, attempt + 1);
      }
    }
    throw new Error("Publish blocked: no deployable build result was produced.");
  } finally {
    if (previewWasPaused) {
      await resources.runtime.restartPreviewServerAfterPublishBuild(sandbox, session.sessionId, workDir).catch((error) => {
        resources.log.warn(
          {
            sid: session.sessionId,
            err: error instanceof Error ? error.message : String(error),
          },
          "failed to restart preview server after publish build"
        );
      });
    }
    if (!keepBuildDir) {
      sandbox.commands
        .run(`rm -rf ${buildDir}`, {
          timeoutMs: 10_000,
          requestTimeoutMs: 15_000,
        })
        .catch(() => {});
    }
  }
}

export async function ensurePublishSourceReady(
  resources: StudioPublishResources,
  sandbox: Sandbox,
  session: SessionRecord,
  send: SseSend,
  opts: { requestRef?: string | null; ownerUserId?: string | null } = {}
): Promise<boolean> {
  const workDir = session.workDir ?? "/home/user/app";
  if (!(await resources.snapshots.isDefaultWebScaffold(sandbox, workDir))) return true;

  const restoreRefs = resources.snapshots.snapshotRestoreRefs(opts.requestRef, session);
  if (restoreRefs.length > 0) {
    send({
      phase: "restoring",
      message: "Restoring the latest saved source…",
    });
    const restored = await resources.snapshots.restoreSandboxFromCandidates(sandbox, restoreRefs, session, opts.ownerUserId);
    if (restored.restored) {
      if (restored.restoredFrom && /^s_[a-f0-9]{16}$/.test(restored.restoredFrom)) {
        session.originSid = restored.restoredFrom;
      }
      await markSessionStateIfCurrent(session.sessionId, "deploying", session.sandboxId).catch(() => false);
      send({
        phase: "restored",
        message: "Source restored. Rechecking…",
      });
      if (!(await resources.snapshots.isDefaultWebScaffold(sandbox, workDir))) {
        return true;
      }
      send({
        log: "[deploy] Source restore completed, but /home/user/app/frontend/src/App.tsx still matches the starter scaffold.\n",
      });
    } else {
      send({
        log: `[deploy] Source restore before publish failed: ${restored.reason ?? "unknown"}\n`,
      });
    }
  }

  send({
    error:
      "Publish blocked: the sandbox is serving the default starter page, not the generated web app. " +
      "Refresh/reopen the editor and wait for the generated preview to restore before publishing again.",
  });
  send({
    log:
      "[deploy] Refused to deploy default scaffold from /home/user/app/frontend/src/App.tsx. " +
      "This prevents overwriting the last good app snapshot with the starter template.\n",
  });
  return false;
}

/**
 * Run `npm run build` in an isolated copy of the project so the live preview
 * (and the user's preview iframe) are completely unaffected.
 *
 * On success: session.prebuildPassed = true so the UI can show
 * "ready to publish", but deploySse still re-runs publish prep in its own
 * isolated copy to avoid mutating the live preview output.
 * On failure: record the failed readiness check without changing source.
 * Background verification is observational; only an explicit user turn may
 * edit the terminal source snapshot.
 *
 * This method is intentionally fire-and-forget (`void`-called). Errors are
 * swallowed and logged — a failed silent prebuild is not fatal; deploySse
 * will re-run the check at publish time as a fallback.
 */
export async function runSilentPrebuild(resources: StudioPublishResources, sandbox: Sandbox, session: SessionRecord, send: SseSend): Promise<void> {
  const workDir = session.workDir ?? "/home/user/app";
  const buildDir = `/tmp/atoms-prebuild-${session.sessionId.replace(/[^a-z0-9]/gi, "")}`;
  const tag = `[silent-prebuild session=${session.sessionId}]`;

  try {
    // Use the same materialized isolation boundary as the real deploy path.
    // A root node_modules symlink points outside Turbopack's filesystem root
    // and makes Next 16 panic before it can report an application error.
    await sandbox.commands.run(buildIsolatedDeployCopyCommand(workDir, buildDir), {
      timeoutMs: E2B_MAX_TIMEOUT_MS,
      requestTimeoutMs: E2B_MAX_TIMEOUT_MS,
    });

    // Run npm run build in the isolated copy.
    const silentSend: SseSend = () => {
      /* swallow all events */
    };
    await prebuildInSandbox(sandbox, buildDir, silentSend);
    const persisted = await setPrebuildPassedIfCurrent(session.sessionId, session.sandboxId, true);
    if (!persisted) {
      resources.log.warn(`${tag} discarded successful prebuild from stale sandbox lifecycle ${session.sandboxId}`);
      return;
    }
    session.prebuildPassed = true;
    resources.log.info(`${tag} ✓ prebuild passed`);
    send({ phase: "publish-ready", message: "Build passed. Ready to publish" });
  } catch (err) {
    const issueSummary = summarizePublishIssue(resources, err);
    try {
      const persisted = await setPrebuildPassedIfCurrent(session.sessionId, session.sandboxId, false);
      if (persisted) {
        session.prebuildPassed = false;
      }
    } catch (persistError) {
      resources.log.warn(`${tag} could not persist failed readiness: ${String(persistError).slice(0, 200)}`);
    } finally {
      resources.log.warn(`${tag} ✗ prebuild failed without editing source: ${issueSummary.slice(0, 200)}`);
    }
  } finally {
    // Clean up temp dir to free sandbox disk space.
    try {
      await sandbox.commands.run(`rm -rf ${buildDir}`, { timeoutMs: 10_000, requestTimeoutMs: 15_000 });
    } catch (cleanupError) {
      resources.log.warn(`${tag} could not remove isolated prebuild directory: ${String(cleanupError).slice(0, 200)}`);
    }
  }
}

export function summarizePublishIssue(resources: StudioPublishResources, error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\s+\n/g, "\n")
    .trim()
    .slice(-2000);
}

export async function runPublishAutoFix(
  resources: StudioPublishResources,
  sandbox: Sandbox,
  session: SessionRecord,
  env: AppRuntimeEnv,
  issueSummary: string,
  send: SseSend,
  attempt: number
): Promise<void> {
  const autoFixSend: SseSend = (data) => {
    if (typeof data.log === "string" && data.log.trim()) {
      send({ log: `[deploy] ${data.log.trim()}\n` });
      return;
    }
    if (typeof data.error === "string" && data.error.trim()) {
      send({ log: `[deploy] auto-fix error: ${data.error.trim()}\n` });
      return;
    }
    if (typeof data.phase === "string" && typeof data.message === "string") {
      send({ log: `[deploy] ${data.message}\n` });
      return;
    }
    if (typeof data.content === "string" && data.content.trim()) {
      send({ log: `[deploy] auto-fix: ${data.content.trim()}\n` });
      return;
    }
    const toolUse = data.toolUse as { name?: string; summary?: string } | undefined;
    if (toolUse?.name) {
      const summary = toolUse.summary?.trim();
      send({
        log: `[deploy] auto-fix tool ${toolUse.name}${summary ? `: ${summary}` : ""}\n`,
      });
      return;
    }
    if (typeof data.toolError === "string" && data.toolError.trim()) {
      send({ log: `[deploy] auto-fix tool error: ${data.toolError.trim()}\n` });
    }
  };

  const prompt =
    "A user clicked Publish for this generated app. Production checks failed, so your only job is to fix the deployment-blocking issue inside /home/user/app.\n\n" +
    "[Rules]\n" +
    "1. Fix only what blocks publish. Do not redesign the app.\n" +
    "2. Prefer the smallest safe patch.\n" +
    "3. If a dependency is missing, install it in /home/user/app.\n" +
    "4. If the build output points to a TypeScript, Vite, or backend compile issue, fix the exact root cause.\n" +
    "5. After applying the fix, stop. Do not explain the whole app.\n\n" +
    `### Publish check failure (attempt ${attempt})\n` +
    issueSummary;

  const result = await runClaudeAgentLoop(sandbox, session, prompt, env, autoFixSend, {
    agentKey: "publish-guard",
    totalBudgetMs: 3 * 60 * 1000,
  });

  if (result.stopReason === "error" || result.stopReason === "budget_exceeded") {
    throw new Error(`Auto-fix could not complete (${result.stopReason}).\n${issueSummary}`);
  }
}
