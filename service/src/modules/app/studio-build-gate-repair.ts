import type { ArtifactGate, StudioGateEvaluation } from "@atoms-demo/harness";

const REPAIRABLE_STUDIO_GATES = ["code", "database", "browser"] as const satisfies readonly ArtifactGate[];

type RepairableStudioGate = (typeof REPAIRABLE_STUDIO_GATES)[number];

type StudioWorkspaceVerification = { ok: boolean; issues: string[] };

const TRANSIENT_STUDIO_VERIFICATION_ISSUES = [
  /Preview is not ready during the (?:browser|database) completion gate/i,
  /Public Preview did not return HTTP 200/i,
  /Public Preview HTML did not include any Next\.js client scripts/i,
  /Public Preview client assets are not browser-loadable/i,
  /Public Preview could not be verified/i,
  /Browser rendered (?:an empty|a zero-sized|only an application shell)/i,
  /(?:(?:React|The frontend) did not hydrate|Browser remained in a loading state)/i,
] as const;

function gateLabel(gate: RepairableStudioGate): string {
  return `${gate[0].toUpperCase()}${gate.slice(1)}`;
}

/**
 * Runs the same deterministic completion gates that will later be persisted by
 * the BuildGraph runtime, while the paid implementation loop can still repair
 * the workspace. Deploy stays outside this loop because it is a platform
 * finalization concern rather than a generated-source defect.
 */
export async function verifyRepairableStudioBuildGates(args: {
  requiredGates: readonly ArtifactGate[];
  evaluate: (gate: RepairableStudioGate) => Promise<StudioGateEvaluation>;
}): Promise<{ ok: boolean; issues: string[] }> {
  const required = new Set(args.requiredGates);
  const issues: string[] = [];

  for (const gate of REPAIRABLE_STUDIO_GATES) {
    if (!required.has(gate)) continue;
    try {
      const evaluation = await args.evaluate(gate);
      if (evaluation.status !== "failed") continue;
      const evidence = evaluation.evidence.length > 0 ? evaluation.evidence : [`${gate} gate failed without diagnostic evidence.`];
      issues.push(...evidence.slice(0, 8).map((item) => `${gateLabel(gate)} completion gate: ${item}`));
    } catch (error) {
      issues.push(`${gateLabel(gate)} completion gate could not run: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { ok: issues.length === 0, issues };
}

/**
 * Gives a dev Preview one bounded settling window before a paid model repair.
 * Only known transport/render-readiness failures are eligible; source,
 * manifest, interaction, persistence, and type-check failures remain strict.
 */
export async function verifyStudioWorkspaceBeforeRepair(args: {
  verify: () => Promise<StudioWorkspaceVerification>;
  beforeRetry?: () => Promise<void> | void;
}): Promise<StudioWorkspaceVerification> {
  const first = await args.verify();
  const shouldRetry =
    !first.ok && first.issues.length > 0 && first.issues.every((issue) => TRANSIENT_STUDIO_VERIFICATION_ISSUES.some((pattern) => pattern.test(issue)));

  if (!shouldRetry) return first;
  await args.beforeRetry?.();
  return args.verify();
}
