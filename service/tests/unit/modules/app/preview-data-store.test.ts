import type { PrismaService } from "@/infra/prisma/prisma.service";
import { readPreviewData, savePreviewData } from "@/modules/app/preview/data-store";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";

const binding = { id: "project", userId: "owner", runtimeSessionId: "active" };
const payload = gzipSync("synthetic");
const sha256 = createHash("sha256").update(payload).digest("hex");

function setup(rows: unknown[]) {
  const query = vi.fn().mockResolvedValue(rows);
  const execute = vi.fn().mockResolvedValue(1);
  const tx = { $queryRaw: query, $executeRaw: execute };
  const prisma = { $queryRaw: query, $transaction: vi.fn((run) => run(tx)) } as unknown as PrismaService;
  const save = (bytes = payload) => savePreviewData(prisma, "project", "owner", "active", bytes);
  const read = () => readPreviewData(prisma, "project", "owner");
  return { query, execute, save, read };
}

it("locks the owned current runtime, upserts binary data with a digest, and verifies the stored bytes", async () => {
  const { query, execute, save, read } = setup([{ ...binding, payload: new Uint8Array(payload), sha256 }]);
  await save();
  expect(query.mock.calls[0][0].join(" ")).toContain("FOR UPDATE");
  expect(query.mock.calls[0].slice(1)).toEqual(["project", "owner", "active"]);
  expect(execute.mock.calls[0].slice(1)).toEqual(["project", payload, sha256]);
  expect(await read()).toEqual(payload);
  expect(query.mock.calls[1].slice(1)).toEqual(["project", "owner"]);
});

it("distinguishes a missing backup from a missing or foreign project", async () => {
  expect(await setup([{ ...binding, payload: null, sha256: null }]).read()).toBeNull();
  for (const rows of [[], [{ ...binding, userId: "Owner" }], [{ ...binding, id: "other" }]]) {
    const { read, save, execute } = setup(rows);
    await expect(read()).rejects.toThrow();
    await expect(save()).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  }
});

it("rejects an old runtime and malformed or oversized writes without replacing data", async () => {
  const { save, execute } = setup([{ ...binding, runtimeSessionId: "old" }]);
  await expect(save()).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
  const valid = setup([binding]);
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(32), Buffer.concat([payload, Buffer.alloc(8 * 1024 * 1024)])]) {
    await expect(valid.save(bytes)).rejects.toThrow();
  }
  expect(valid.query).not.toHaveBeenCalled();
});

it("fails closed on digest mismatch and strips driver diagnostics", async () => {
  const { read, save, execute, query } = setup([{ ...binding, payload, sha256: "invalid" }]);
  await expect(read()).rejects.toThrow("Preview data could not be read safely.");
  execute.mockRejectedValue(new Error("private parameter"));
  await expect(save()).rejects.toThrow(/^Preview data could not be saved safely\.$/);
  query.mockRejectedValue(new Error("private parameter"));
  await expect(read()).rejects.toThrow(/^Preview data could not be read safely\.$/);
});
