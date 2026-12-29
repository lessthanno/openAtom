import { Injectable } from "@nestjs/common";
import type { StudioBuildCheckpoint, StudioCheckpointStore } from "@atoms-demo/harness";

import { Prisma } from "@/db";
import { PrismaService } from "@/infra/prisma/prisma.service";

@Injectable()
export class StudioBuildExecutionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async ensureExecution(executionId: string, buildSessionId: string): Promise<void> {
    let execution = await this.prisma.studioBuildExecution.findUnique({
      where: { executionId },
      select: { buildSessionId: true },
    });
    if (!execution) {
      try {
        execution = await this.prisma.studioBuildExecution.create({
          data: { executionId, buildSessionId },
          select: { buildSessionId: true },
        });
      } catch (error) {
        // A second worker may have won the first-write race. Re-read the
        // durable owner instead of using Prisma upsert: the MariaDB adapter
        // implements upsert through an internal transaction, which can mask
        // the original database error as "rollback transaction already
        // closed" after long-running Studio turns.
        execution = await this.prisma.studioBuildExecution.findUnique({
          where: { executionId },
          select: { buildSessionId: true },
        });
        if (!execution) throw error;
      }
    }
    if (execution.buildSessionId !== buildSessionId) {
      throw new Error(`Studio build execution ${executionId} belongs to a different build session`);
    }
  }

  checkpointStore(executionId: string, buildSessionId: string): StudioCheckpointStore {
    return {
      load: async () => this.loadCheckpoint(executionId),
      save: async (checkpoint) => this.saveCheckpoint(buildSessionId, checkpoint),
    };
  }

  async loadCheckpoint(executionId: string): Promise<StudioBuildCheckpoint | null> {
    const row = await this.prisma.studioBuildExecution.findUnique({
      where: { executionId },
      select: { checkpoint: true },
    });
    return row?.checkpoint ? parseCheckpoint(row.checkpoint) : null;
  }

  async getExecutionStatus(executionId: string): Promise<string | null> {
    const row = await this.prisma.studioBuildExecution.findUnique({ where: { executionId }, select: { status: true } });
    return row?.status ?? null;
  }

  async transitionStatus(executionId: string, from: readonly string[], to: string): Promise<boolean> {
    const updated = await this.prisma.studioBuildExecution.updateMany({
      where: { executionId, status: { in: [...from] } },
      data: { status: to },
    });
    return updated.count === 1;
  }

  async saveCheckpoint(buildSessionId: string, checkpoint: StudioBuildCheckpoint): Promise<void> {
    let existing = await this.prisma.studioBuildExecution.findUnique({
      where: { executionId: checkpoint.executionId },
      select: { buildSessionId: true, revision: true, checkpoint: true, status: true },
    });
    if (!existing) {
      await this.ensureExecution(checkpoint.executionId, buildSessionId);
      existing = await this.prisma.studioBuildExecution.findUnique({
        where: { executionId: checkpoint.executionId },
        select: { buildSessionId: true, revision: true, checkpoint: true, status: true },
      });
    }
    if (!existing) throw new Error(`Studio build execution ${checkpoint.executionId} disappeared during checkpoint save`);
    if (existing.buildSessionId !== buildSessionId) {
      throw new Error(`Studio build execution ${checkpoint.executionId} belongs to a different build session`);
    }
    if (existing.status === "CANCELLED" || existing.status === "FINALIZING" || existing.status === "DELIVERED") {
      throw new Error(`Cannot overwrite terminal-owned Studio build execution ${checkpoint.executionId} (${existing.status})`);
    }
    if (existing.revision >= checkpoint.revision) {
      const stored = existing.checkpoint ? parseCheckpoint(existing.checkpoint) : null;
      if (stored && stored.revision === checkpoint.revision && JSON.stringify(stored) === JSON.stringify(checkpoint)) return;
      throw new Error(`Stale Studio build checkpoint revision ${checkpoint.revision}; stored revision is ${existing.revision}`);
    }
    const updated = await this.prisma.studioBuildExecution.updateMany({
      where: { executionId: checkpoint.executionId, revision: existing.revision,
        status: checkpoint.status === "awaiting_runtime" ? "AWAITING_RUNTIME" : { notIn: ["CANCELLED", "FINALIZING", "DELIVERED"] } },
      data: {
        status: checkpoint.status.toUpperCase(),
        revision: checkpoint.revision,
        checkpoint: checkpoint as unknown as Prisma.InputJsonValue,
      },
    });
    if (updated.count !== 1) throw new Error(`Concurrent Studio build checkpoint write rejected for ${checkpoint.executionId}`);
  }

  async saveImplementationSnapshot(buildSessionId: string, checkpoint: StudioBuildCheckpoint): Promise<void> {
    const existing = await this.prisma.studioBuildExecution.findUnique({
      where: { executionId: checkpoint.executionId },
      select: { buildSessionId: true, revision: true, status: true },
    });
    if (!existing) throw new Error(`Studio build execution ${checkpoint.executionId} does not exist`);
    if (existing.buildSessionId !== buildSessionId) {
      throw new Error(`Studio build execution ${checkpoint.executionId} belongs to a different build session`);
    }
    if (existing.status !== "IMPLEMENTING") {
      throw new Error(`Cannot checkpoint Studio implementation ${checkpoint.executionId} while status is ${existing.status}`);
    }
    if (checkpoint.revision !== existing.revision + 1) {
      throw new Error(`Studio implementation checkpoint revision must advance from ${existing.revision} to ${existing.revision + 1}`);
    }
    const updated = await this.prisma.studioBuildExecution.updateMany({
      where: { executionId: checkpoint.executionId, revision: existing.revision, status: "IMPLEMENTING" },
      data: {
        status: "IMPLEMENTING",
        revision: checkpoint.revision,
        checkpoint: checkpoint as unknown as Prisma.InputJsonValue,
      },
    });
    if (updated.count !== 1) throw new Error(`Concurrent Studio implementation checkpoint write rejected for ${checkpoint.executionId}`);
  }

  async saveCancellation(buildSessionId: string, checkpoint: StudioBuildCheckpoint): Promise<boolean> {
    const existing = await this.prisma.studioBuildExecution.findUnique({
      where: { executionId: checkpoint.executionId },
      select: { buildSessionId: true, revision: true, status: true },
    });
    if (!existing) throw new Error(`Studio build execution ${checkpoint.executionId} does not exist`);
    if (existing.buildSessionId !== buildSessionId) {
      throw new Error(`Studio build execution ${checkpoint.executionId} belongs to a different build session`);
    }
    if (existing.status === "CANCELLED") return true;
    if (existing.status === "FINALIZING" || existing.status === "DELIVERED") return false;
    const updated = await this.prisma.studioBuildExecution.updateMany({
      where: {
        executionId: checkpoint.executionId,
        revision: existing.revision,
        status: { notIn: ["CANCELLED", "FINALIZING", "DELIVERED"] },
      },
      data: {
        status: "CANCELLED",
        revision: checkpoint.revision,
        checkpoint: checkpoint as unknown as Prisma.InputJsonValue,
      },
    });
    if (updated.count === 1) return true;
    const raced = await this.getExecutionStatus(checkpoint.executionId);
    if (raced === "CANCELLED") return true;
    if (raced === "FINALIZING" || raced === "DELIVERED") return false;
    throw new Error(`Concurrent Studio cancellation write rejected for ${checkpoint.executionId}`);
  }

  async claimLease(executionId: string, owner: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + ttlMs);
    const claimed = await this.prisma.studioBuildExecution.updateMany({
      where: {
        executionId,
        OR: [{ leaseOwner: null }, { leaseExpiresAt: { lt: now } }, { leaseOwner: owner }],
      },
      data: { leaseOwner: owner, leaseExpiresAt },
    });
    return claimed.count === 1;
  }

  async releaseLease(executionId: string, owner: string): Promise<void> {
    await this.prisma.studioBuildExecution.updateMany({
      where: { executionId, leaseOwner: owner },
      data: { leaseOwner: null, leaseExpiresAt: null },
    });
  }
}

function parseCheckpoint(value: Prisma.JsonValue): StudioBuildCheckpoint {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Stored Studio build checkpoint is not an object");
  const record = value as Record<string, Prisma.JsonValue>;
  if (
    typeof record.executionId !== "string" ||
    record.graphVersion !== 1 ||
    (record.status !== "awaiting_runtime" && record.status !== "running" && record.status !== "completed" && record.status !== "failed") ||
    typeof record.revision !== "number" ||
    typeof record.updatedAt !== "string" ||
    !Array.isArray(record.nodeStates) ||
    !Array.isArray(record.artifacts) ||
    !Array.isArray(record.gates) ||
    !Array.isArray(record.fileDiff)
  ) {
    throw new Error("Stored Studio build checkpoint does not match contract version 1");
  }
  return value as unknown as StudioBuildCheckpoint;
}
