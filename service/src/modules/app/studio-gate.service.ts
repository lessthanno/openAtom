import { missingTaskActions, taskProofArgs, type TaskActions } from "./task-action-proof";
import { runCaptured, shellEscape } from "@/lib/app-runtime";
import { assessBrowserDeliveryEvidence, detectBrowserDeliveryRequirements, type BrowserDeliveryEvidence, runBrowserDeliveryGate, runBrowserDeliveryPersistenceGate } from "@/lib/browser-delivery-gate";
import { type SessionRecord } from "@/lib/e2b-sessions";
import { type StudioGateEvaluationContext } from "@atoms-demo/harness";
import { Injectable } from "@nestjs/common";
import { Sandbox } from "e2b";
import { sanitizeStudioDiagnostic } from "./studio-build-checkpoint-projection";
import { isLegacyNextWorkspace } from "./legacy-next";
import { validateStudioDatabaseInvariant } from "./studio-db-invariant";
import { verifyStudioPreviewReadiness } from "./studio-preview-readiness";
import { isTransientPreviewDeliveryFailure, runPreviewVerificationOperation, StudioCancellationProbe, waitForPreviewProbeRetry } from "./studio-turn-support";
import { verifyPublicPreviewAssets } from "./gates/public-assets";
import { verifyGeneratedAppRender } from "./gates/generated-render";

function describePassedProbes(kind: string, probes: ReadonlyArray<{ name: string; ok: boolean }> = []): string[] {
  const names = probes.filter((probe) => probe.ok).map((probe) => probe.name);
  return names.length > 0 ? [`${kind}: ${names.join(", ")}`] : [];
}

// Scoped to one verification pass. Never retain evidence across edits or restores.
export type ProbePair = {
  taskActions?: TaskActions;
  collectCover?: boolean;
  compileFrontend?: boolean;
  restoreAfterReload?: boolean;
  restoreBoard?: boolean;
  previousPersistence?: BrowserDeliveryEvidence["persistence"];
  proof?: {
    persistenceOnly?: boolean;
    snapshot: StudioGateEvaluationContext["afterSnapshot"];
    executionId: string;
    sandbox: Sandbox;
    url: string;
    workDir: string;
    evidence: BrowserDeliveryEvidence;
  };
};

/** Decides whether a generated app really works: code, database and browser. */

@Injectable()
export class StudioGateService {
  public async evaluateStudioBuildGate(
    context: StudioGateEvaluationContext,
    sandbox: Sandbox,
    session: SessionRecord,
    userRequest: string,
    isCancellationRequested?: StudioCancellationProbe,
    onProjectCover?: (jpeg: string) => void,
    pair?: ProbePair
  ): Promise<{ status: "passed" | "failed" | "not_applicable"; evidence: string[] }> {
    if (context.gate === "code") {
      // Bundle in memory so an invalid .svelte or .js module is repairable
      // before delivery. This is a fixed command, never a model-provided script.
      const checker = pair?.compileFrontend && context.afterSnapshot.files.some(f=>f.path === "frontend/src/App.vue")
        ? "./node_modules/.bin/vue-tsc --noEmit --pretty false"
        : "npx --no-install tsc --noEmit --pretty false";
      const compile = pair?.compileFrontend ? ` && node --input-type=module -e 'import {build} from "vite"; await build({configFile:"frontend/vite.config.ts",build:{write:false},logLevel:"error"})'` : "";
      const result = await runCaptured(sandbox, checker + compile, {
        cwd: session.workDir,
        timeoutMs: 60_000,
        requestTimeoutMs: 75_000,
      });
      return result.exitCode === 0
        ? { status: "passed", evidence: [compile ? "TypeScript and Vite build passed" : "TypeScript check passed (tsc --noEmit exit code 0)"] }
        : {
            status: "failed",
            evidence: [`E2B TypeScript${compile ? " / Vite" : ""} command exited ${result.exitCode}: ${(result.stdout || result.stderr || "no diagnostics").slice(-1200)}`],
          };
    }

    const legacy = isLegacyNextWorkspace(context.beforeSnapshot.files);
    if (legacy && !isLegacyNextWorkspace(context.afterSnapshot.files)) {
      return { status: "failed", evidence: ["The existing Next.js app no longer has its original workspace structure."] };
    }
    if (context.gate === "database") {
      // File paths cannot prove that an earlier persistence check succeeded.
      const backendSelected = context.graph.nodes.some((node) => node.capabilityId === "backend-data");
      if (!backendSelected) {
        return { status: "not_applicable", evidence: ["This app does not persist data"] };
      }
      const databasePath = legacy ? "lib/db.ts" : "backend/src/db.ts";
      const beforeDatabaseSource = context.beforeSnapshot.files.find((file) => file.path === databasePath)?.text;
      const afterDatabaseSource = context.afterSnapshot.files.find((file) => file.path === databasePath)?.text;
      const sourceInvariant = validateStudioDatabaseInvariant({ beforeSource: beforeDatabaseSource, afterSource: afterDatabaseSource });
      if (!sourceInvariant.ok) {
        return {
          status: "failed",
          evidence: sourceInvariant.issues.slice(0, 8).map((issue) => `Canonical database source invariant failed: ${issue.replaceAll("backend/src/db.ts", databasePath)}`),
        };
      }
      const scanRoots = legacy ? "app lib components" : "backend/src frontend/src";
      const migrations = legacy ? "lib/migrations.ts" : "backend/src/migrations.ts";
      const canonicalDatabaseInventory = [
        "set -eu",
        `test -f ${databasePath}`,
        `grep -q 'globalThis' ${databasePath}`,
        `grep -q 'getDb' ${databasePath}`,
        `grep -q 'PGlite.create' ${databasePath}`,
        `! grep -Eq 'new[[:space:]]+PGlite[[:space:]]*\\(' ${databasePath}`,
        `duplicate=$(find ${scanRoots} -type f \\( -name '*.ts' -o -name '*.tsx' \\) ! -path '${databasePath}' -print0 | xargs -0 grep -lE 'new[[:space:]]+PGlite[[:space:]]*\\(|PGlite\\.create[[:space:]]*\\(' 2>/dev/null || true)`,
        'test -z "$duplicate"',
        `if test -f ${migrations}; then ! grep -Eq '(let|var)[[:space:]]+_?migrated' ${migrations}; fi`,
        `find ${legacy ? "app/api" : "backend/src"} -type f \\( -name '*.ts' -o -name '*.tsx' \\) ! -path '${databasePath}' -print | sort`,
      ].join("; ");
      const inventory = await runCaptured(sandbox, `bash -lc ${shellEscape(canonicalDatabaseInventory)}`, {
        cwd: session.workDir,
        timeoutMs: 15_000,
        requestTimeoutMs: 20_000,
      });
      const routeFiles = (inventory.stdout || "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => legacy
          ? /^app\/api\/(?:[A-Za-z0-9._@()\[\]-]+\/)*route\.ts$/.test(line) && !line.split("/").includes("..")
          : /^backend\/src\/(?:[A-Za-z0-9._@()-]+\/)*[A-Za-z0-9._@()-]+\.tsx?$/.test(line) && !line.includes("["))
        .slice(0, 20);
      if (inventory.exitCode !== 0 || routeFiles.length === 0) {
        return {
          status: "failed",
          evidence: [
            `Database gate requires the canonical process-global PGlite singleton and backend route evidence: ${sanitizeStudioDiagnostic(
              inventory.stderr || inventory.stdout || "inventory command failed"
            )}`,
          ],
        };
      }
      const mutationPattern = legacy
        ? "export[[:space:]]+((async[[:space:]]+)?function|const)[[:space:]]+(POST|PUT|PATCH|DELETE)[[:space:]]*[(=:]"
        : "\\.(post|put|patch|delete)[[:space:]]*\\(";
      const mutationEvidenceCommand = [
        "matched=0",
        ...routeFiles.map(
          (file) =>
            `if grep -Eq '${mutationPattern}' ${shellEscape(file)} && ` +
            `grep -Eq '(getDb|query|exec)[[:space:]]*\\(' ${shellEscape(file)}; then echo ${shellEscape(file)}; matched=1; fi`
        ),
        'test "$matched" = 1',
      ].join("; ");
      const mutationEvidence = await runCaptured(sandbox, `bash -lc ${shellEscape(mutationEvidenceCommand)}`, {
        cwd: session.workDir,
        timeoutMs: 15_000,
        requestTimeoutMs: 20_000,
      });
      if (mutationEvidence.exitCode !== 0) {
        return {
          status: "failed",
          evidence: [
            `Database gate found no mutating business API route that executes the PGlite data layer: ${sanitizeStudioDiagnostic(
              mutationEvidence.stderr || mutationEvidence.stdout || "mutation inventory failed"
            )}`,
          ],
        };
      }
      // Do not probe every generated GET route here. Read-side business APIs
      // may legitimately surface upstream 4xx/5xx state (rate limits, auth,
      // unavailable feeds) in Preview without invalidating Atoms's build.
      // The database contract is proven by the canonical invariant, a real
      // mutation route, local storage, and the declared persistence roundtrip.
      const localPreview = await runPreviewVerificationOperation(
        () => verifyStudioPreviewReadiness(sandbox, { rejectDefaultScaffold: true, portAttempts: 1 }),
        isCancellationRequested
      );
      if (localPreview.status !== "ready") {
        throw new Error(`Preview is not ready during the database completion gate (${localPreview.status}).`);
      }
      // Disk evidence is checked next to the actual write in the isolated
      // runner. A new preview need not initialize its own database on GET.
      if (pair) delete pair.proof;
      const contract = pair?.previousPersistence && context.afterSnapshot.files.find(f => f.path === ".atoms-delivery.json")?.digest;
      const contractArg = contract && /^[a-f0-9]{64}$/.test(contract) ? " --verified-contract=" + contract : "";
      const probe = (includeInteractions: boolean) => runBrowserDeliveryPersistenceGate({
        includeInteractions,
        previousPersistence: includeInteractions ? pair?.previousPersistence : undefined,
        previewUrl: session.previewUrl,
        execute: async (command) => {
          const result = await runPreviewVerificationOperation(
            () =>
              runCaptured(sandbox, command + (includeInteractions && (onProjectCover || pair?.collectCover) ? " --project-cover" : "") + (includeInteractions ? contractArg + taskProofArgs(pair?.taskActions) : ""), {
                cwd: session.workDir,
                timeoutMs: 90_000,
                requestTimeoutMs: 100_000,
              }),
            isCancellationRequested,
            () => {
              void Promise.resolve(
                sandbox.commands.run("pkill -f '[b]rowser-delivery-gate.mjs' 2>/dev/null || true", {
                  cwd: session.workDir,
                  timeoutMs: 10_000,
                  requestTimeoutMs: 15_000,
                })
              ).catch(() => {});
            }
          );
          return { exitCode: result.exitCode, stdout: result.stdout || "", stderr: result.stderr || "" };
        },
      });
      let persistenceDelivery = await probe(Boolean(pair));
      // Keep interaction failures on the browser gate's normal diagnostic and retry path.
      const persistenceOnly = !persistenceDelivery.ok;
      if (pair && persistenceOnly) persistenceDelivery = await probe(false);
      if (pair && persistenceDelivery.ok && persistenceDelivery.evidence) {
        pair.proof = {
          persistenceOnly, snapshot: context.afterSnapshot, executionId: context.executionId, sandbox,
          url: session.previewUrl, workDir: session.workDir, evidence: persistenceDelivery.evidence,
        };
      }
      if (!persistenceDelivery.ok) {
        return {
          status: "failed",
          evidence: persistenceDelivery.issues.slice(0, 8).map((issue) => `Database manifest persistence proof failed: ${sanitizeStudioDiagnostic(issue)}`),
        };
      }
      const persistenceNames =
        persistenceDelivery.evidence?.persistence
          .filter((probe) => probe.ok)
          .map((probe) => probe.name)
          .join(", ") || "default probe";
      return {
        status: "passed",
        evidence: [
          `Write endpoints: ${(mutationEvidence.stdout || "").trim().split(/\s+/).join(", ")}`,
          persistenceDelivery.evidence?.reusedPersistence
            ? `Prior database write, reload and read-back verified for an unchanged data path: ${persistenceNames}`
            : `Wrote, reloaded, and read back in a real browser; data remained: ${persistenceNames}`,
        ],
      };
    }

    if (context.gate === "browser") {
      const local = await runPreviewVerificationOperation(
        () => verifyStudioPreviewReadiness(sandbox, { rejectDefaultScaffold: true, portAttempts: 1 }),
        isCancellationRequested
      );
      if (local.status !== "ready") {
        throw new Error(`Preview is not ready during the browser completion gate (${local.status}).`);
      }
      const publicIssues = await this.verifyPublicPreviewAssets(session.previewUrl, isCancellationRequested);
      if (publicIssues.length > 0) return { status: "failed", evidence: publicIssues.slice(0, 8) };
      const sourcePath = legacy ? /^(?:app|lib|components)\/.+\.tsx?$/ : /^(?:frontend|backend)\/.+\.(?:ts|tsx|js|jsx|mjs|svelte|vue)$/;
      const sourceByPath = Object.fromEntries(
        context.afterSnapshot.files
          .filter((file): file is typeof file & { text: string } => typeof file.text === "string" && sourcePath.test(file.path))
          .map((file) => [file.path, file.text])
      );
      const requirements = detectBrowserDeliveryRequirements(sourceByPath);
      if (pair?.compileFrontend && /可交互|可直接操作|点击|勾选|切换|拖拽|方向键|\b(?:interactive|click|toggle|drag|keyboard)\b/i.test(userRequest)) requirements.interaction = true;
      if (pair?.restoreAfterReload) requirements.restoreAfterReload = true;
      if (pair?.restoreBoard) requirements.restoreBoard = true;
      let delivery: Awaited<ReturnType<typeof runBrowserDeliveryGate>> | null = null;
      const proof = pair?.proof;
      if (pair) delete pair.proof;
      if (proof && !proof.persistenceOnly && proof.snapshot === context.afterSnapshot && proof.executionId === context.executionId &&
          proof.sandbox === sandbox && proof.url === session.previewUrl && proof.workDir === session.workDir) {
        const assessment = assessBrowserDeliveryEvidence(proof.evidence, requirements);
        if (assessment.ok) delivery = { ...assessment, evidence: proof.evidence };
      }
      for (let attempt = 0; !delivery?.ok && attempt < 3; attempt++) {
        delivery = await runBrowserDeliveryGate({
          previewUrl: session.previewUrl,
          sourceByPath,
          requirements,
          execute: async (command) => {
            const result = await runPreviewVerificationOperation(
              () =>
                runCaptured(sandbox, command + taskProofArgs(pair?.taskActions) + (onProjectCover ? " --project-cover" : ""), {
                  cwd: session.workDir,
                  timeoutMs: 90_000,
                  requestTimeoutMs: 100_000,
                }),
              isCancellationRequested,
              () => {
                void Promise.resolve(
                  sandbox.commands.run("pkill -f '[b]rowser-delivery-gate.mjs' 2>/dev/null || true", {
                    cwd: session.workDir,
                    timeoutMs: 10_000,
                    requestTimeoutMs: 15_000,
                  })
                ).catch(() => {});
              }
            );
            return { exitCode: result.exitCode, stdout: result.stdout || "", stderr: result.stderr || "" };
          },
        });
        if (delivery.ok || !isTransientPreviewDeliveryFailure(delivery)) break;
        if (attempt < 2) await waitForPreviewProbeRetry(1_500, isCancellationRequested);
      }
      if (!delivery) return { status: "failed", evidence: ["Browser delivery verification did not run."] };
      if (delivery.ok) {
        const missing = missingTaskActions(pair?.taskActions, delivery.evidence);
        if (missing.length) return { status: "failed", evidence: missing };
      }
      if (delivery.ok && delivery.evidence?.projectCover) onProjectCover?.(delivery.evidence.projectCover);
      return delivery.ok
        ? {
            status: "passed",
            evidence: [
              "Chromium opened the page with HTTP 200 and the page was operable",
              ...describePassedProbes("Interaction", delivery.evidence?.interactions),
              ...describePassedProbes("Download", delivery.evidence?.downloads),
            ],
          }
        : { status: "failed", evidence: delivery.issues.slice(0, 8) };
    }

    const deploymentRequested = /(?:\bdeploy(?:ment|ed)?\b|\bpublish(?:ed|ing)?\b|部署|发布)/i.test(userRequest);
    if (!deploymentRequested) {
      return { status: "not_applicable", evidence: ["This turn did not request publish"] };
    }
    const deployedUrl = session.deployedUrl && !/\.e2b\.app\b/i.test(session.deployedUrl) ? session.deployedUrl : null;
    if (!deployedUrl) {
      return { status: "failed", evidence: ["Production deployment was requested but no non-E2B deployed URL exists for this session."] };
    }
    try {
      const response = await fetch(deployedUrl, { signal: AbortSignal.timeout(20_000) });
      await response.arrayBuffer();
      return response.ok
        ? { status: "passed", evidence: [`Public URL returned ${response.status}: ${new URL(deployedUrl).origin}`] }
        : { status: "failed", evidence: [`Production URL returned HTTP ${response.status}.`] };
    } catch (error) {
      return { status: "failed", evidence: [`Production URL check failed: ${error instanceof Error ? error.message : String(error)}`] };
    }
  }

  private verifyPublicPreviewAssets(previewUrl: string, isCancellationRequested?: StudioCancellationProbe) {
    return verifyPublicPreviewAssets(previewUrl, isCancellationRequested);
  }

  public async verifyGeneratedAppRender(sandbox: Sandbox, session: SessionRecord, legacy = false): Promise<{ ok: boolean; issues: string[] }> {
    return verifyGeneratedAppRender(sandbox, session, this.verifyPublicPreviewAssets.bind(this), legacy);
  }
}
