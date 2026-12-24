import { localStage } from "../local-stage";
import type { StudioGateEvaluationContext } from "@atoms-demo/harness";
import type { SessionRecord } from "@/lib/e2b-sessions";
import type { Sandbox } from "e2b";
import type { ProbePair } from "../studio-gate.service";
import type { TurnServices } from "./turn-context";

// npm can materialize the root lock between the implementation and verification snapshots.
type Snapshot = StudioGateEvaluationContext["afterSnapshot"];
export function onlyInstallationLockChanged(before: Snapshot, after: Snapshot) {
  if (before.id === after.id || !after.files.some(f => f.path === "package-lock.json")) return false;
  const remaining = new Map(before.files.filter(f => f.path !== "package-lock.json").map(f => [f.path, f.digest]));
  for (const file of after.files) {
    if (file.path === "package-lock.json") continue;
    if (remaining.get(file.path) !== file.digest) return false;
    remaining.delete(file.path);
  }
  return remaining.size === 0;
}

export type VerifiedCode = {
  executionId: string;
  source: string;
  sandbox: Sandbox;
  sandboxId: string;
  generation?: number;
  workDir: string;
  fingerprint: string;
  reasons: string[];
};

export async function takeCodeProof(
  pass: VerifiedCode | undefined, context: StudioGateEvaluationContext,
  sandbox: Sandbox, session: SessionRecord, liveId: () => Promise<string>
) {
  if (!pass || context.gate !== "code" || !pass.reasons.length || pass.executionId !== context.executionId ||
      pass.sandbox !== sandbox || pass.sandboxId !== session.sandboxId || pass.generation !== session.generation ||
      pass.workDir !== session.workDir || !/^install:[a-f0-9]{64}$/.test(pass.fingerprint) ||
      pass.fingerprint !== session.syncedDependencyFingerprint || !/^workspace:[a-f0-9]{64}$/.test(pass.source) ||
      pass.source !== context.afterSnapshot.id || await liveId().catch(() => null) !== pass.source) return;
  return { status: "passed" as const, evidence: [...pass.reasons, "Same-turn TypeScript check reused for identical source and installation"] };
}

export type VerifiedDatabase = {
  probe: NonNullable<ProbePair["proof"]>;
  reasons: string[];
  sandboxId: string;
  generation?: number;
  fingerprint: string;
};

// Only an in-memory handoff from successful repair verification to immediate
// finalization. The checkpoint may predate verification, so check live bytes too.
export async function takeDatabaseProof(
  pass: VerifiedDatabase | undefined, context: StudioGateEvaluationContext,
  sandbox: Sandbox, session: SessionRecord, liveId: () => Promise<string>
) {
  if (!pass || context.gate !== "database") return;
  const { probe } = pass;
  if (probe.executionId !== context.executionId || probe.snapshot.id !== context.afterSnapshot.id ||
      probe.sandbox !== sandbox || pass.sandboxId !== session.sandboxId || pass.generation !== session.generation ||
      !/^install:[a-f0-9]{64}$/.test(pass.fingerprint) || pass.fingerprint !== session.syncedDependencyFingerprint ||
      probe.url !== session.previewUrl || probe.workDir !== session.workDir ||
      !probe.evidence.persistence?.length || !probe.evidence.persistence.every(p => p.ok) ||
      !/^workspace:[a-f0-9]{64}$/.test(probe.snapshot.id) || await liveId().catch(() => null) !== probe.snapshot.id) return;
  return { ...probe, snapshot: context.afterSnapshot };
}

export async function timed<T>(log: TurnServices["log"], sid: string, turnId: string, stage: string, fn: () => Promise<T>) {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const ms = Math.round(performance.now() - start);
    void localStage(sid, stage, ms);
    log.info?.({ event: "studio_stage_duration", sid, turnId, stage, ms }, "Studio stage duration");
  }
}
