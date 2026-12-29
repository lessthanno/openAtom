import { updateSessionRuntime, type SessionRecord } from "@/lib/e2b-sessions";
import { Sandbox } from "e2b";
import { StudioBuildCancelledError } from "../studio-build-runtime.service";
import { runPreviewVerificationOperation } from "../studio-turn-support";
import { type StudioSnapshotResources } from "./resources";
import { restoreSandboxFromSid } from "./restore-source";

export function snapshotRestoreRefs(resources: StudioSnapshotResources, requestRef: string | null | undefined, session: SessionRecord): string[] {
  return Array.from(
    new Set(
      [session.buildSessionId, requestRef, session.originSid, session.sessionId].map((value) => (typeof value === "string" ? value.trim() : "")).filter(Boolean)
    )
  );
}

export async function restoreSandboxFromCandidates(
  resources: StudioSnapshotResources,
  sandbox: Sandbox,
  refs: string[],
  session: SessionRecord,
  ownerUserId?: string | null
): Promise<{
  restored: boolean;
  reason?: string;
  appName?: string;
  appDescription?: string;
  agentId?: string;
  restoredFrom?: string;
}> {
  let lastReason = refs.length > 0 ? "unknown" : "no restore ref";
  for (const ref of refs) {
    const result = await restoreSandboxFromSid(resources, sandbox, ref, session, ownerUserId);
    if (result.restored) {
      return { ...result, restoredFrom: ref };
    }
    lastReason = `${ref}: ${result.reason ?? "unknown"}`;
  }
  return { restored: false, reason: lastReason };
}

export async function isDefaultWebScaffold(resources: StudioSnapshotResources, sandbox: Sandbox, workDir = "/home/user/app"): Promise<boolean> {
  try {
    const result = await sandbox.commands.run(
      // The plain JS starter has no HTML attribute. All five share the source marker.
      "for file in frontend/src/App.tsx frontend/src/App.vue frontend/src/App.svelte frontend/src/app.component.ts frontend/src/render.js; do " +
        "if test -f \"$file\" && grep -q 'ATOMS_TRANSIENT_SCAFFOLD_V1' \"$file\"; then echo DEFAULT_SCAFFOLD; break; fi; done",
      {
        cwd: workDir,
        timeoutMs: 5_000,
        requestTimeoutMs: 10_000,
      }
    );
    return (result.stdout || "").includes("DEFAULT_SCAFFOLD");
  } catch {
    return false;
  }
}

/**
 * Shared turn-sandbox rebuild used by SSE reconnect and in-turn recovery.
 * Creates a replacement E2B sandbox, restores durable source, then rebinds Redis.
 */
export async function rebuildTurnSandboxFromDurableSource(
  resources: StudioSnapshotResources,
  input: {
    createSandbox: () => Promise<Sandbox | null>;
    session: SessionRecord;
    restoreRef: string;
    userId?: string | null;
    isCancellationRequested: () => Promise<boolean>;
  }
): Promise<{ sandbox: Sandbox; agentId?: string; appName?: string; appDescription?: string } | { cancelled: true } | { failed: string }> {
  const replacement = await input.createSandbox();
  if (!replacement) return { cancelled: true };
  const replacedLifecycleId = input.session.sandboxId;
  try {
    const restored = await runPreviewVerificationOperation(
      () => restoreSandboxFromSid(resources, replacement, input.restoreRef, input.session, input.userId),
      input.isCancellationRequested,
      async () => {
        await replacement.kill().catch(() => {});
      }
    );
    if (await input.isCancellationRequested()) {
      await replacement.kill().catch(() => {});
      return { cancelled: true };
    }
    if (!restored.restored) {
      await replacement.kill().catch(() => {});
      return { failed: restored.reason ?? "unknown" };
    }
    const previewUrl = `https://${replacement.getHost(3000)}`;
    Object.assign(input.session, {
      sandboxId: replacement.sandboxId,
      previewUrl,
      workDir: "/home/user/app",
      state: "active" as const,
      originSid: input.restoreRef,
    });
    const runtimeUpdated = await updateSessionRuntime(input.session.sessionId, replacedLifecycleId, {
      sandboxId: replacement.sandboxId,
      previewUrl,
      workDir: input.session.workDir,
      state: "active",
      originSid: input.restoreRef,
    });
    if (!runtimeUpdated) {
      await replacement.kill().catch(() => {});
      return { cancelled: true };
    }
    await resources.runtime.refreshSessionDependencyFingerprint(replacement, input.session).catch(() => {});
    return {
      sandbox: replacement,
      ...(restored.agentId ? { agentId: restored.agentId } : {}),
      ...(restored.appName ? { appName: restored.appName } : {}),
      ...(restored.appDescription ? { appDescription: restored.appDescription } : {}),
    };
  } catch (error) {
    await replacement.kill().catch(() => {});
    if (error instanceof StudioBuildCancelledError) return { cancelled: true };
    throw error;
  }
}
