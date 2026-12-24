import { expect, it, vi } from "vitest";
import { SessionRepository } from "@/modules/session/session.repository";
import { SessionService } from "@/modules/session/session.service";

it.each(["s_old", null])("does not let app history saves write the runtime pointer (%s)", async (runtimeSessionId) => {
  const project = { id: "0123456789ab", buildType: "app", userId: "owner", runtimeSessionId: "s_live" };
  const buildSession = {
    findUnique: vi.fn().mockResolvedValue(project),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    findUniqueOrThrow: vi.fn().mockResolvedValue(project),
  };
  const service = new SessionService(new SessionRepository({ buildSession } as never));
  await service.upsert({ id: "owner" } as never, project.id, { buildType: "app", runtimeSessionId, history: [] });
  expect(buildSession.updateMany.mock.calls[0][0].data).not.toHaveProperty("runtimeSessionId");
});

it("ignores the stale public link on a page-hide save after unpublish", async () => {
  const project = { id: "0123456789ab", buildType: "app", userId: "owner", builtAgentId: "demo", builtAgentUrl: null };
  const buildSession = {
    findUnique: vi.fn().mockResolvedValue(project),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    findUniqueOrThrow: vi.fn().mockResolvedValue(project),
  };
  const service = new SessionService(new SessionRepository({ buildSession } as never));
  await service.upsert({ id: "owner" } as never, project.id, {
    buildType: "app", history: [], builtAgent: { id: "demo", name: "Test", url: "https://old.example.test", slug: "test", description: "" },
  });
  expect(buildSession.updateMany.mock.calls[0][0].data).not.toHaveProperty("builtAgentUrl");
});
