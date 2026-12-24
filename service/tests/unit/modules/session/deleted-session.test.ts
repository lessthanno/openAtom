import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { expect, it, vi } from "vitest";
import { SessionRepository } from "@/modules/session/session.repository";
import { SessionService } from "@/modules/session/session.service";

const user = { id: "owner" } as never;
const sid = "0123456789ab";

it("rechecks only the session identity, respecting ownership without touching recents", async () => {
  const findUnique = vi.fn().mockResolvedValueOnce({ id: sid, userId: "owner" })
    .mockResolvedValueOnce(null).mockResolvedValueOnce({ id: sid, userId: "other" });
  const service = new SessionService(new SessionRepository({ buildSession: { findUnique } } as never));
  await expect(service.checkAccess(user, sid)).resolves.toEqual({ session: { id: sid } });
  expect(findUnique).toHaveBeenCalledWith({ where: { id: sid }, select: { id: true, userId: true } });
  await expect(service.checkAccess(user, sid)).resolves.toEqual({ session: null });
  await expect(service.checkAccess(user, sid)).rejects.toBeInstanceOf(ForbiddenException);
});

it.each([true, false])("never re-creates an app from a stale PUT, including a revision-zero race (already deleted: %s)", async (deleted) => {
  const buildSession = {
    findUnique: vi.fn().mockResolvedValueOnce(deleted ? null : { id: sid, userId: "owner", historyRevision: 0 }).mockResolvedValue(null),
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    create: vi.fn(),
  };
  const service = new SessionService(new SessionRepository({ buildSession } as never));
  await expect(service.upsert(user, sid, { buildType: "app", historyRevision: 0, history: [] })).rejects.toBeInstanceOf(NotFoundException);
  expect(buildSession.create).not.toHaveBeenCalled();
});

it("still creates new projects from an explicit POST", async () => {
  const buildSession = {
    findUnique: vi.fn().mockResolvedValue(null), updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    count: vi.fn().mockResolvedValue(0), create: vi.fn().mockResolvedValue({ id: sid, buildType: "app", historyRevision: 1 }),
  };
  const service = new SessionService(new SessionRepository({ buildSession } as never));
  await expect(service.create(user, { sid, buildType: "app" })).resolves.toMatchObject({ session: { id: sid } });
  expect(buildSession.create).toHaveBeenCalledOnce();
});
