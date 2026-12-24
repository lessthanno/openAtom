import { runCaptured, shellEscape } from "@/lib/app-runtime";
import { runBrowserDeliveryGate, runBrowserDeliveryPersistenceGate } from "@/lib/browser-delivery-gate";
import { type SessionRecord } from "@/lib/e2b-sessions";
import { type StudioGateEvaluationContext } from "@atoms-demo/harness";
import { Injectable } from "@nestjs/common";
import { Sandbox } from "e2b";
import { sanitizeStudioDiagnostic } from "./studio-build-checkpoint-projection";
import { validateStudioDatabaseInvariant } from "./studio-db-invariant";
import { verifyStudioPreviewReadiness } from "./studio-preview-readiness";
import { isTransientPreviewDeliveryFailure, runPreviewVerificationOperation, StudioCancellationProbe, waitForPreviewProbeRetry } from "./studio-turn-support";
import { verifyPublicPreviewAssets } from "./gates/public-assets";
import { verifyGeneratedAppRender } from "./gates/generated-render";

function describePassedProbes(kind: string, probes: ReadonlyArray<{ name: string; ok: boolean }> = []): string[] {
  const names = probes.filter((probe) => probe.ok).map((probe) => probe.name);
  return names.length > 0 ? [`${kind}: ${names.join(", ")}`] : [];
}

/** Decides whether a generated app really works: code, database and browser. */

@Injectable()
export class StudioGateService {
  public async evaluateStudioBuildGate(
    context: StudioGateEvaluationContext,
    sandbox: Sandbox,
    session: SessionRecord,
    userRequest: string,
    isCancellationRequested?: StudioCancellationProbe
  ): Promise<{ status: "passed" | "failed" | "not_applicable"; evidence: string[] }> {
    if (context.gate === "code") {
      const result = await runCaptured(sandbox, "npx --no-install tsc --noEmit --pretty false", {
        cwd: session.workDir,
        timeoutMs: 60_000,
        requestTimeoutMs: 75_000,
      });
      return result.exitCode === 0
        ? { status: "passed", evidence: ["TypeScript check passed (tsc --noEmit exit code 0)"] }
        : {
            status: "failed",
            evidence: [`E2B TypeScript command exited ${result.exitCode}: ${(result.stdout || result.stderr || "no diagnostics").slice(-1200)}`],
          };
    }

    if (context.gate === "database") {
      // File paths cannot prove that an earlier persistence check succeeded.
      const backendSelected = context.graph.nodes.some((node) => node.capabilityId === "backend-data");
      if (!backendSelected) {
        return { status: "not_applicable", evidence: ["This app does not persist data"] };
      }
      const beforeDatabaseSource = context.beforeSnapshot.files.find((file) => file.path === "backend/src/db.ts")?.text;
      const afterDatabaseSource = context.afterSnapshot.files.find((file) => file.path === "backend/src/db.ts")?.text;
      const sourceInvariant = validateStudioDatabaseInvariant({ beforeSource: beforeDatabaseSource, afterSource: afterDatabaseSource });
      if (!sourceInvariant.ok) {
        return {
          status: "failed",
          evidence: sourceInvariant.issues.slice(0, 8).map((issue) => `Canonical database source invariant failed: ${issue}`),
        };
      }
      const canonicalDatabaseInventory = [
        "set -eu",
        "test -f backend/src/db.ts",
        "grep -q 'globalThis' backend/src/db.ts",
        "grep -q 'getDb' backend/src/db.ts",
        "grep -q 'PGlite.create' backend/src/db.ts",
        "! grep -Eq 'new[[:space:]]+PGlite[[:space:]]*\\(' backend/src/db.ts",
        "duplicate=$(find backend/src frontend/src -type f \\( -name '*.ts' -o -name '*.tsx' \\) ! -path 'backend/src/db.ts' -print0 | xargs -0 grep -lE 'new[[:space:]]+PGlite[[:space:]]*\\(|PGlite\\.create[[:space:]]*\\(' 2>/dev/null || true)",
        'test -z "$duplicate"',
        "if test -f backend/src/migrations.ts; then ! grep -Eq '(let|var)[[:space:]]+_?migrated' backend/src/migrations.ts; fi",
        "find backend/src -type f \\( -name '*.ts' -o -name '*.tsx' \\) ! -path 'backend/src/db.ts' -print | sort",
      ].join("; ");
      const inventory = await runCaptured(sandbox, `bash -lc ${shellEscape(canonicalDatabaseInventory)}`, {
        cwd: session.workDir,
        timeoutMs: 15_000,
        requestTimeoutMs: 20_000,
      });
      const routeFiles = (inventory.stdout || "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /^backend\/src\/(?:[A-Za-z0-9._@()-]+\/)*[A-Za-z0-9._@()-]+\.tsx?$/.test(line) && !line.includes("["))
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
      const mutationEvidenceCommand = [
        "matched=0",
        ...routeFiles.map(
          (file) =>
            `if grep -Eq '\\.(post|put|patch|delete)[[:space:]]*\\(' ${shellEscape(file)} && ` +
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
      const persistenceDelivery = await runBrowserDeliveryPersistenceGate({
        previewUrl: session.previewUrl,
        execute: async (command) => {
          const result = await runPreviewVerificationOperation(
            () =>
              runCaptured(sandbox, command, {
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
          `Wrote, reloaded, and read back in a real browser; data remained: ${persistenceNames}`,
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
      const sourceByPath = Object.fromEntries(
        context.afterSnapshot.files
          .filter((file): file is typeof file & { text: string } => typeof file.text === "string" && /^(?:frontend|backend)\/.+\.(?:ts|tsx)$/.test(file.path))
          .map((file) => [file.path, file.text])
      );
      let delivery: Awaited<ReturnType<typeof runBrowserDeliveryGate>> | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        delivery = await runBrowserDeliveryGate({
          previewUrl: session.previewUrl,
          sourceByPath,
          execute: async (command) => {
            const result = await runPreviewVerificationOperation(
              () =>
                runCaptured(sandbox, command, {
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

  public async verifyGeneratedAppRender(sandbox: Sandbox, session: SessionRecord): Promise<{ ok: boolean; issues: string[] }> {
    return verifyGeneratedAppRender(sandbox, session, this.verifyPublicPreviewAssets.bind(this));
  }
}
