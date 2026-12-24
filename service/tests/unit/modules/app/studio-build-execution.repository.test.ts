import { describe, expect, it, vi } from "vitest";

import { StudioBuildExecutionRepository } from "@/modules/app/studio-build-execution.repository";
import type { StudioBuildCheckpoint } from "@atoms-demo/harness";

function checkpoint(revision = 2): StudioBuildCheckpoint {
  return {
    executionId: "studio:build:turn",
    graphVersion: 1,
    status: "running",
    revision,
    updatedAt: "2026-08-15T00:00:00.000Z",
    nodeStates: [],
    artifacts: [],
    gates: [],
    fileDiff: [],
  };
}

describe("StudioBuildExecutionRepository", () => {
  it("rejects an execution id that is already bound to another build session", async () => {
    const delegate = { findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_other" }) };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await expect(repository.ensureExecution("studio:build:turn", "build_1")).rejects.toThrow(/different build session/);
  });

  it("persists checkpoints with optimistic revision compare-and-swap", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_1", revision: 1, checkpoint: checkpoint(1) }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await repository.saveCheckpoint("build_1", checkpoint(2));

    expect(delegate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { executionId: "studio:build:turn", revision: 1, status: { notIn: ["CANCELLED", "FINALIZING", "DELIVERED"] } },
        data: expect.objectContaining({ status: "RUNNING", revision: 2 }),
      })
    );
  });

  it("persists an implementation recovery snapshot without leaving IMPLEMENTING", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_1", revision: 1, status: "IMPLEMENTING" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);
    const implementationCheckpoint = { ...checkpoint(2), afterSnapshotId: "workspace:after" };

    await expect(repository.saveImplementationSnapshot("build_1", implementationCheckpoint)).resolves.toBeUndefined();

    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { executionId: implementationCheckpoint.executionId, revision: 1, status: "IMPLEMENTING" },
      data: expect.objectContaining({ status: "IMPLEMENTING", revision: 2, checkpoint: implementationCheckpoint }),
    });
  });

  it("rejects a stale checkpoint instead of overwriting newer durable state", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_1", revision: 3, checkpoint: checkpoint(3) }),
      updateMany: vi.fn(),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await expect(repository.saveCheckpoint("build_1", checkpoint(2))).rejects.toThrow(/Stale Studio build checkpoint/);
    expect(delegate.updateMany).not.toHaveBeenCalled();
  });

  it("never lets a stale checkpoint overwrite a cancelled terminal execution", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_1", revision: 1, checkpoint: checkpoint(1), status: "CANCELLED" }),
      updateMany: vi.fn(),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await expect(repository.saveCheckpoint("build_1", checkpoint(2))).rejects.toThrow(/terminal-owned Studio build execution.*CANCELLED/);
    expect(delegate.updateMany).not.toHaveBeenCalled();
  });

  it("stores the cancelled checkpoint and terminal status in one optimistic write", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_1", revision: 1, status: "IMPLEMENTING" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);
    const cancelled = { ...checkpoint(2), status: "failed" as const, error: { code: "implementation-cancelled", message: "cancelled" } };

    await repository.saveCancellation("build_1", cancelled);

    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { executionId: cancelled.executionId, revision: 1, status: { notIn: ["CANCELLED", "FINALIZING", "DELIVERED"] } },
      data: expect.objectContaining({ status: "CANCELLED", revision: 2, checkpoint: cancelled }),
    });
  });

  it("allows Stop to atomically replace gate-completed before archive finalization", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_1", revision: 4, status: "COMPLETED" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);
    const cancelled = { ...checkpoint(5), status: "failed" as const, error: { code: "implementation-cancelled", message: "cancelled" } };

    await repository.saveCancellation("build_1", cancelled);

    expect(delegate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { executionId: cancelled.executionId, revision: 4, status: { notIn: ["CANCELLED", "FINALIZING", "DELIVERED"] } },
        data: expect.objectContaining({ status: "CANCELLED" }),
      })
    );
  });

  it("does not let Stop overwrite an execution after completion owns FINALIZING", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValue({ buildSessionId: "build_1", revision: 4, status: "FINALIZING" }),
      updateMany: vi.fn(),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await expect(
      repository.saveCancellation("build_1", { ...checkpoint(5), status: "failed", error: { code: "implementation-cancelled", message: "cancelled" } })
    ).resolves.toBe(false);

    expect(delegate.updateMany).not.toHaveBeenCalled();
  });

  it("creates a missing execution once without transactional upsert", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValueOnce(null),
      create: vi.fn().mockResolvedValue({ buildSessionId: "build_1" }),
      upsert: vi.fn(),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await repository.ensureExecution("studio:build:turn", "build_1");

    expect(delegate.create).toHaveBeenCalledWith({
      data: { executionId: "studio:build:turn", buildSessionId: "build_1" },
      select: { buildSessionId: true },
    });
    expect(delegate.upsert).not.toHaveBeenCalled();
  });

  it("re-reads the durable owner when another worker wins the create race", async () => {
    const delegate = {
      findUnique: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ buildSessionId: "build_1" }),
      create: vi.fn().mockRejectedValue(new Error("duplicate key")),
    };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await expect(repository.ensureExecution("studio:build:turn", "build_1")).resolves.toBeUndefined();
    expect(delegate.findUnique).toHaveBeenCalledTimes(2);
  });

  it("claims and releases the database lease with an owner-bound update", async () => {
    const delegate = { updateMany: vi.fn().mockResolvedValue({ count: 1 }) };
    const repository = new StudioBuildExecutionRepository({ studioBuildExecution: delegate } as never);

    await expect(repository.claimLease("exec_1", "worker_1", 60_000)).resolves.toBe(true);
    await repository.releaseLease("exec_1", "worker_1");

    expect(delegate.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: { executionId: "exec_1", leaseOwner: "worker_1" }, data: { leaseOwner: null, leaseExpiresAt: null } })
    );
  });
});
