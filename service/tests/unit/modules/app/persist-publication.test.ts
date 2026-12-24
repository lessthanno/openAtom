import { it, expect, vi } from "vitest";
import { Prisma } from "@/db";
import { persistPublishedAppMetadata } from "@/modules/app/publish/deployment-identity";

const visitor = { id: "visitor" };
const project = { id: "demo", title: "Test", builtAgentName: "Test", builtAgentDesc: "" };
const input = { requestId: "demo", session: { sessionId: "s_0123456789abcdef" } as never, user: visitor, buildSessionId: "demo", existingAgentId: null, flyAppName: "test", deployedUrl: "https://example.test/" };
function fixture() {
  const agent = { id: "a", slug: "test", updatedAt: new Date() };
  const db = {
    buildSession: { findFirst: vi.fn().mockResolvedValue(project), update: vi.fn() },
    agent: { upsert: vi.fn().mockResolvedValue(agent), update: vi.fn().mockResolvedValue(agent) },
  };
  const transaction = vi.fn((fn: (tx: typeof db) => unknown) => fn(db));
  const resources = { prisma: { ...db, $transaction: transaction }, log: { error: vi.fn(), warn: vi.fn() } };
  return { db, resources, transaction };
}
it("uses only fields supported by the generated Agent schema when publishing an anonymous project", async () => {
  const { db, resources } = fixture();
  await persistPublishedAppMetadata(resources as never, input);
  const args = db.agent.upsert.mock.calls[0][0];
  const fields = new Set<string>(Object.keys(Prisma.AgentScalarFieldEnum));
  for (const patch of [args.create, args.update]) expect(Object.keys(patch).filter(k => !fields.has(k))).toEqual([]);
  expect(args.create.creatorId).toBe(visitor.id);
  expect(args.create.buildSessionId).toBe(project.id);
  expect(db.buildSession.update).toHaveBeenCalledOnce();
});

import { persistRelease } from "@/modules/app/publish/persist-release";
const calls = vi.hoisted(() => ({ cache: vi.fn(), destroy: vi.fn() }));
vi.mock("@/lib/e2b-sessions", () => ({ setDeployInfo: calls.cache }));
vi.mock("@/modules/app/publish/teardown", () => ({ destroyFlyApp: calls.destroy }));

function releaseFixture() {
  vi.clearAllMocks();
  const { resources, db, transaction } = fixture();
  const archive = vi.fn().mockResolvedValue({ agentId: "a" });
  const count = vi.fn().mockResolvedValue(0);
  Object.assign(resources.prisma.agent, { count });
  Object.assign(resources, { snapshots: { archiveAndPersistApp: archive } });
  const send = vi.fn();
  calls.destroy.mockResolvedValue({ ok: true });
  calls.cache.mockResolvedValue(undefined);
  const run = (createdHere = true) => persistRelease({
    ...input, resources: resources as never, sandbox: {} as never, send, deployLog: vi.fn(),
    isFirstDeploy: true, createdHere, id: project.id, durableBuildSessionId: project.id,
  });
  return { db, resources, transaction, archive, send, count, run };
}
it("does not write outside the visitor project", async () => {
  const { resources, db } = releaseFixture();
  db.buildSession.findFirst.mockResolvedValue(null);
  await expect(persistPublishedAppMetadata(resources as never, input)).rejects.toThrow("unavailable");
  expect(db.agent.upsert).not.toHaveBeenCalled();
});
it("commits before caching, reports success even with Redis unavailable", async () => {
  const { run, transaction, db, send } = releaseFixture();
  calls.cache.mockRejectedValueOnce(new Error("offline"));
  await run();
  expect(transaction).toHaveBeenCalledOnce();
  expect(db.buildSession.update.mock.invocationCallOrder[0]).toBeLessThan(calls.cache.mock.invocationCallOrder[0]);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ deployed: expect.any(Object) }));
  expect(calls.destroy).not.toHaveBeenCalled();
});
it.each([[true, 0, 1], [false, 0, 0], [true, 1, 0], [true, null, 0]] as const)(
  "on failed commit only removes an unlinked new app (created=%s, linked=%s)", async (created, linked, removals) => {
    const { run, db, count, send, archive } = releaseFixture();
    db.buildSession.update.mockRejectedValue(new Error("write failed"));
    count.mockResolvedValue(linked);
    await run(created);
    expect(send).toHaveBeenCalledWith({ error: expect.any(String) });
    expect(calls.cache).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
    expect(calls.destroy).toHaveBeenCalledTimes(removals);
  });
