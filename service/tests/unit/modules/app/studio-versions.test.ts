import type { StudioBuildCheckpoint } from "@atoms-demo/harness";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTurn } from "@/lib/session-events";
import { projectStudioReport } from "@/modules/app/studio-report.service";
import { createStudioServices } from "../../../helpers/studio-services";

const redis = { exists: vi.fn() };
vi.mock("@/lib/runtime-redis", async (importOriginal) => ({ ...(await importOriginal<object>()), getRuntimeRedis: () => redis }));
vi.mock("@/lib/session-events", async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveTurn: vi.fn() }));

const user = { id: "visitor-1" } as never;

function setup(versionExists = true) {
  const prisma = {
    appSnapshot: {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce(versionExists ? { id: "v1" } : null)
        .mockResolvedValue({ id: "v8" }),
    },
  };
  const services = createStudioServices(prisma as never, {} as never, {} as never, {} as never, { info: vi.fn(), warn: vi.fn() } as never);
  services.resolveRuntimeSessionRef = vi.fn().mockResolvedValue({ sessionId: "s_live", buildSessionId: "build-1" });
  services.restoreRuntime = vi.fn().mockResolvedValue({ previewUrl: "https://preview.test" });
  services.appendRestoredVersion = vi.fn().mockResolvedValue({ id: "v9", sourceRevision: 9 });
  return { prisma, services };
}

describe("restoreVersion", () => {
  beforeEach(() => {
    redis.exists.mockReset().mockResolvedValue(0);
    vi.mocked(getActiveTurn).mockReset().mockResolvedValue(null);
  });

  it("records the restored source as a new version once the workspace is ready", async () => {
    const { services } = setup();
    await expect(services.restoreVersion("build-1", "v1", { user })).resolves.toMatchObject({ versionId: "v9", label: "v9" });
    expect(services.restoreRuntime).toHaveBeenCalledWith("build-1", { restoreFromSid: "v1" }, { user });
  });

  it("never replaces the current version with itself", async () => {
    const { prisma, services } = setup();
    prisma.appSnapshot.findFirst.mockResolvedValue({ id: "v1" });
    await expect(services.restoreVersion("build-1", "v1", { user })).rejects.toMatchObject({ status: 409 });
    expect(services.restoreRuntime).not.toHaveBeenCalled();
    expect(services.appendRestoredVersion).not.toHaveBeenCalled();
  });
  it("only accepts versions that belong to the project", async () => {
    const { prisma, services } = setup(false);
    await expect(services.restoreVersion("build-1", "other", { user })).rejects.toMatchObject({ status: 404 });
    expect(prisma.appSnapshot.findFirst.mock.calls[0][0].where).toEqual({ id: "other", buildSessionId: "build-1" });
    expect(services.restoreRuntime).not.toHaveBeenCalled();
  });

  it("refuses while a build or a publish is running", async () => {
    const { services } = setup();
    vi.mocked(getActiveTurn).mockResolvedValueOnce({ turnId: "t" } as never);
    await expect(services.restoreVersion("build-1", "v1", { user })).rejects.toMatchObject({ status: 409 });
    redis.exists.mockResolvedValueOnce(1);
    await expect(services.restoreVersion("build-1", "v1", { user })).rejects.toMatchObject({ status: 409 });
    expect(services.restoreRuntime).not.toHaveBeenCalled();
  });

  it("does not record a version when the workspace could not be restored", async () => {
    const { services } = setup();
    services.restoreRuntime = vi.fn().mockRejectedValue(new Error("sandbox unavailable"));
    await expect(services.restoreVersion("build-1", "v1", { user })).rejects.toThrow("sandbox unavailable");
    expect(services.appendRestoredVersion).not.toHaveBeenCalled();
  });
});

describe("projectStudioReport", () => {
  const checkpoint = {
    status: "completed",
    nodeStates: [{ nodeId: "backend-data", status: "completed", startedAt: "2026-12-24T00:00:00.000Z", finishedAt: "2026-12-24T00:00:30.000Z" }],
    gates: [
      { gate: "code", required: true, status: "passed", evidence: ["api_key=abc123"], checkedAt: "2026-12-24T00:01:00.000Z" },
      { gate: "deploy", required: false, status: "not_applicable", evidence: [] },
    ],
    fileDiff: [{ path: "app/page.tsx", action: "modified", additions: 4, deletions: 1 }],
  } as unknown as StudioBuildCheckpoint;
  const execution = {
    createdAt: new Date("2026-12-24T00:00:00.000Z"),
    settledAt: new Date("2026-12-24T00:02:00.000Z"),
    updatedAt: new Date("2026-12-24T00:02:00.000Z"),
  };

  it("lists steps, checks that applied and changed files", () => {
    const report = projectStudioReport(checkpoint, execution);
    expect(report).toMatchObject({ durationMs: 120_000, files: { total: 1, additions: 4, deletions: 1 } });
    expect(report.steps).toEqual([{ id: "backend-data", label: "API and data", status: "completed", durationMs: 30_000 }]);
    expect(report.checks.map((check) => check.id)).toEqual(["code"]);
  });

  it("redacts secrets in evidence", () => {
    expect(JSON.stringify(projectStudioReport(checkpoint, execution))).not.toContain("abc123");
  });
});
