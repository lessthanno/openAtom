import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { gzipSync, gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { turnFile } from "@/modules/app/snapshots/turn-file";
import { exportSource } from "@/modules/app/snapshots/export-source";

const owner = { id: "owner" };
const sid = "abcdef012345";
const turnId = "t_10203040";
const executionId = "studio:" + sid + ":" + turnId;
const path = "frontend/src/App.tsx";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function snapshot(text: string | null) {
  const files = [
    { path: "logo.png", digest: hash("png"), size: 3 },
    ...(text === null ? [] : [{ path, text, digest: hash(text), size: Buffer.byteLength(text) }]),
  ];
  return { id: "workspace:" + hash(JSON.stringify(files.map(({ path, digest, size }) => ({ path, digest, size })))), files };
}

function fixture(before: string | null = "a", after: string | null = "b") {
  const beforeSnapshot = snapshot(before);
  const afterSnapshot = snapshot(after);
  const checkpoint = { beforeSnapshotId: beforeSnapshot.id, afterSnapshotId: afterSnapshot.id, beforeSnapshot, afterSnapshot, executionId };
  const findFirst = vi.fn(async ({ where }) => where.buildSession.userId === owner.id && where.buildSessionId === sid &&
    where.executionId === executionId ? { checkpoint, status: "IMPLEMENTING" } : null);
  const db = { studioBuildExecution: { findFirst } } as never;
  return { db, checkpoint, findFirst };
}

describe("historical turn file", () => {
  it.each([
    ["before\r\n", "after\n"], [null, ""], ["中文", null], ["same", "same"],
  ] as const)("returns exact saved sides, including unchanged reads and empty files: %s -> %s", async (before, after) => {
    const { db, findFirst } = fixture(before, after);
    await expect(turnFile(db, owner, sid, turnId, path)).resolves.toEqual({ before, after });
    expect(findFirst).toHaveBeenCalledWith({
      where: { executionId, buildSessionId: sid, buildSession: { userId: owner.id, buildType: "app" } },
      select: { checkpoint: true },
    });
  });

  it("does not use another owner, project, turn, path or the current workspace", async () => {
    const { db } = fixture();
    for (const args of [
      [{ id: "other" }, sid, turnId, path], [owner, "other", turnId, path], [owner, sid, "t_other", path], [owner, sid, turnId, "App.tsx"],
    ] as const) {
      await expect(turnFile(db, args[0], args[1], args[2], args[3])).rejects.toMatchObject({ status: 404, response: { code: "TURN_FILE_UNAVAILABLE" } });
    }
  });

  it("refuses partial checkpoints, missing raw text, digest corruption and absent entries", async () => {
    for (const mutate of [
      (c: any) => delete c.afterSnapshot, (c: any) => delete c.beforeSnapshot,
      (c: any) => delete c.beforeSnapshot.files[1].text, (c: any) => c.afterSnapshot.files[1].text = "z",
      (c: any) => c.afterSnapshot.files.pop(), (c: any) => c.beforeSnapshotId = "wrong", (c: any) => c.executionId = "another",
    ]) {
      const { db, checkpoint } = fixture();
      mutate(checkpoint);
      await expect(turnFile(db, owner, sid, turnId, path)).rejects.toMatchObject({ status: 404 });
    }
    await expect(turnFile(fixture(null, null).db, owner, sid, turnId, path)).rejects.toMatchObject({ status: 404 });
  });

  it("rejects unsafe paths, hidden files and repeated query parameters before the query", async () => {
    const { db, findFirst } = fixture();
    for (const p of ["/root.ts", "../App.tsx", "foo/../index.js", "%2e%2e/a.ts", "C:\\foo", "", "a\0b.ts", [path, path]]) {
      await expect(turnFile(db, owner, sid, turnId, p as string)).rejects.toMatchObject({ status: 400 });
    }
    for (const p of [".env", ".atoms-delivery.json", "node_modules/pkg/index.js", "pgdata/a.ts", "SKILL.md", "private/users.json"]) {
      await expect(turnFile(db, owner, sid, turnId, p)).rejects.toMatchObject({ status: 404 });
    }
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("rejects both sides if either contains a credential or binary bytes", async () => {
    for (const text of ['const apiKey = "fixture"', 'const password = "fixture"', "Bearer abcdefghijklmn", "postgres://test:test@db", "x\0x"]) {
      await expect(turnFile(fixture(text, "ok").db, owner, sid, turnId, path)).rejects.toMatchObject({ status: 404 });
      await expect(turnFile(fixture("ok", text).db, owner, sid, turnId, path)).rejects.toMatchObject({ status: 404 });
    }
  });
});

function tar(entries: [string, string, string?][]) {
  const chunks: Buffer[] = [];
  for (const [name, value, type = "0"] of entries) {
    const body = Buffer.from(value);
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(body.length.toString(8).padStart(11, "0"), 124);
    header.fill(32, 148, 156);
    header.write(type, 156);
    header.write("ustar  ", 257);
    header.write(header.reduce((sum, n) => sum + n, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    chunks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512, 88));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

function archiveDb(archive: Buffer) {
  const findFirst = vi.fn(async ({ where }) => where.buildSession.userId === owner.id && where.buildSessionId === sid
    ? { archive, archiveSize: archive.byteLength } : null);
  return { db: { appSnapshot: { findFirst } } as never, findFirst };
}

describe("private draft download", () => {
  it("rebuilds a readable tar.gz containing only safe source, without metadata, links or archive padding", async () => {
    const { db, findFirst } = archiveDb(tar([
      ["app/", "", "5"], ["app/package.json", "{}"], ["app/" + path, "你好\n"],
      ["app/.env", "hidden"], ["app/SKILL.md", "hidden"], ["app/.atoms-delivery.json", "hidden"],
      ["app/pgdata/index.ts", "hidden"], ["app/../escape.js", "hidden"], ["app/src/link.ts", "hidden", "2"],
      ["app/backend/data/users.json", "hidden"], ["app/config.ts", 'const secret = "hidden"'], ["app/dist/main.js", "hidden"],
    ]));
    const result = await exportSource(db, owner, sid);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { buildSessionId: sid, buildSession: { userId: owner.id, buildType: "app" }, note: { startsWith: "draft @" } },
      orderBy: [{ sourceRevision: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    }));
    expect(execFileSync("tar", ["-tzf", "-"], { input: result, encoding: "utf8" }).trim().split("\n")).toEqual(["app/package.json", "app/" + path]);
    expect(execFileSync("tar", ["-xOzf", "-", "app/" + path], { input: result, encoding: "utf8" })).toBe("你好\n");
    expect(gunzipSync(result).toString()).not.toMatch(/hidden|XXXX/);
    await expect(exportSource(db, { id: "other" }, sid)).rejects.toMatchObject({ status: 404 });
  });

  it("fails closed on invalid, empty, or ambiguous archives", async () => {
    for (const bytes of [Buffer.from("bad"), tar([["app/.env", "x"]]), tar([["app/a.ts", "x"], ["app/a.ts", "y"]])]) {
      await expect(exportSource(archiveDb(bytes).db, owner, sid)).rejects.toMatchObject({ status: 404, response: { code: "SOURCE_EXPORT_UNAVAILABLE" } });
    }
  });
});
