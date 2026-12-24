import type { StudioBuildCheckpoint } from "@atoms-demo/harness";
import { Injectable } from "@nestjs/common";
import { PrismaService } from "@/infra/prisma/prisma.service";
import type { AuthUser } from "@/common/guards/auth.guard";
import { sanitizeStudioDiagnostic } from "./studio-build-checkpoint-projection";
import { StudioRefService } from "./studio-ref.service";

const STEP_LABELS: Record<string, string> = {
  planner: "Plan",
  designer: "Design",
  frontend: "Frontend",
  "backend-data": "API and data",
  integrator: "Integration",
  verifier: "Verification",
};

const CHECK_LABELS: Record<string, string> = {
  code: "Code",
  database: "Persistence",
  browser: "Browser",
  deploy: "Public URL",
};

/** Explains the latest build from its saved checkpoint, so the page can be reopened at any time. */
@Injectable()
export class StudioReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refs: StudioRefService
  ) {}

  async latest(id: string, opts: { user: AuthUser }) {
    const { buildSessionId } = await this.refs.resolveRuntimeSessionRef(id, opts.user);
    if (!buildSessionId) return { report: null };
    const execution = await this.prisma.studioBuildExecution.findFirst({
      where: { buildSessionId },
      orderBy: { createdAt: "desc" },
      select: { status: true, checkpoint: true, createdAt: true, settledAt: true, updatedAt: true },
    });
    const checkpoint = execution?.checkpoint as unknown as StudioBuildCheckpoint | null | undefined;
    if (!execution || !checkpoint || !Array.isArray(checkpoint.gates)) return { report: null };
    return { report: projectStudioReport(checkpoint, execution) };
  }
}

export function projectStudioReport(checkpoint: StudioBuildCheckpoint, execution: { createdAt: Date; settledAt: Date | null; updatedAt: Date }) {
  const files = checkpoint.fileDiff ?? [];
  const settled = checkpoint.status === "completed" || checkpoint.status === "failed";
  return {
    status: checkpoint.status,
    startedAt: execution.createdAt.toISOString(),
    durationMs: settled ? (execution.settledAt ?? execution.updatedAt).getTime() - execution.createdAt.getTime() : null,
    steps: (checkpoint.nodeStates ?? []).map((node) => ({
      id: node.nodeId,
      label: STEP_LABELS[node.nodeId] ?? node.nodeId,
      status: node.status,
      durationMs: node.startedAt && node.finishedAt ? Math.max(0, Date.parse(node.finishedAt) - Date.parse(node.startedAt)) : null,
    })),
    checks: checkpoint.gates
      .filter((gate) => gate.required || gate.status !== "not_applicable")
      .map((gate) => ({
        id: gate.gate,
        label: CHECK_LABELS[gate.gate] ?? gate.gate,
        status: gate.status,
        evidence: gate.evidence.slice(0, 8).map(sanitizeStudioDiagnostic).filter(Boolean),
        checkedAt: gate.checkedAt ?? null,
      })),
    files: {
      total: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      items: files.slice(0, 60).map(({ path, action, additions, deletions }) => ({ path, action, additions, deletions })),
    },
  };
}
