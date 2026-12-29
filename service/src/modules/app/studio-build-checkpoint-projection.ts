import type { StudioBuildCheckpoint } from "@atoms-demo/harness";

const MAX_DIAGNOSTIC_ENTRIES = 8;
const MAX_DIAGNOSTIC_LENGTH = 1_200;

export function sanitizeStudioDiagnostic(value: string): string {
  const ansiSequence = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");
  const printable = [...value.replace(ansiSequence, "")]
    .map((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127 ? " " : character;
    })
    .join("");
  return printable
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
    .replace(/\b(api[-_ ]?key|access[-_ ]?token|authorization|password|secret)\b\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DIAGNOSTIC_LENGTH);
}

/**
 * Server-only structured diagnostics. Values are bounded and secret-redacted
 * before they reach the NDJSON logger, while retaining enough command/stderr
 * context to diagnose a failed completion gate.
 */
export function boundedStudioCheckpointFailure(checkpoint: StudioBuildCheckpoint) {
  return {
    executionId: checkpoint.executionId,
    revision: checkpoint.revision,
    status: checkpoint.status,
    error: checkpoint.error
      ? {
          code: checkpoint.error.code,
          ...(checkpoint.error.nodeId ? { nodeId: checkpoint.error.nodeId } : {}),
          ...(checkpoint.error.gate ? { gate: checkpoint.error.gate } : {}),
          message: sanitizeStudioDiagnostic(checkpoint.error.message),
        }
      : undefined,
    failedGates: checkpoint.gates
      .filter((gate) => gate.status === "failed" || gate.status === "blocked")
      .map((gate) => ({
        gate: gate.gate,
        status: gate.status,
        evidence: gate.evidence.slice(0, MAX_DIAGNOSTIC_ENTRIES).map(sanitizeStudioDiagnostic).filter(Boolean),
      })),
  };
}

/** Browser/SSE projection: no workspace source, raw command output, or stderr. */
export function publicStudioBuildCheckpoint(checkpoint: StudioBuildCheckpoint): StudioBuildCheckpoint {
  const { studioScope: _privateScope, ...publicCheckpoint } = checkpoint as StudioBuildCheckpoint & { studioScope?: unknown };
  return {
    ...publicCheckpoint,
    beforeSnapshot: undefined,
    afterSnapshot: undefined,
    nodeStates: checkpoint.nodeStates.map((node) => ({
      ...node,
      ...(node.error ? { error: "This build step did not complete." } : {}),
    })),
    artifacts: checkpoint.artifacts.map((artifact) => ({
      ...artifact,
      ref: "internal://studio-build-artifact",
    })),
    gates: checkpoint.gates.map((gate) => ({
      ...gate,
      evidence:
        gate.status === "failed" || gate.status === "blocked"
          ? ["Verification failed. Diagnostic evidence was retained in server logs."]
          : gate.status === "passed"
            ? ["Verification passed."]
            : [],
    })),
    error: checkpoint.error
      ? {
          code: checkpoint.error.code,
          ...(checkpoint.error.nodeId ? { nodeId: checkpoint.error.nodeId } : {}),
          ...(checkpoint.error.gate ? { gate: checkpoint.error.gate } : {}),
          message: "Studio completion verification failed.",
        }
      : undefined,
  };
}
