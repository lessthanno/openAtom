import { expect, it, vi } from "vitest";
import { SessionRepository } from "@/modules/session/session.repository";
import { SessionService } from "@/modules/session/session.service";

it("loads every owned project with covers and bounds the recent list", async () => {
  const rows = Array.from({ length: 27 }, (_, i) => ({id: String(i), buildType: "app"}));
  const findMany = vi.fn(async ({take = rows.length}) => rows.slice(0, take));
  const service = new SessionService(new SessionRepository({ buildSession: { findMany } } as never));
  const user = {id: "owner"} as never;
  expect((await service.list(user, true)).sessions).toHaveLength(27);
  expect(findMany.mock.calls[0][0]).toMatchObject({where:{userId:"owner"},select:{appSnapshots:{take:1}}});
  expect(findMany.mock.calls[0][0]).not.toHaveProperty("take");
  expect((await service.list(user)).sessions).toHaveLength(20);
});
