import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { VersionAccessService } from "@/modules/app/version-access.service";
import { versions } from "@/modules/app/snapshots/versions";
import { exportVersion } from "@/modules/app/snapshots/version-export";

const owner = { id: "first-visitor" };
const guest = { id: "second-visitor" };

function fixture(files: Record<string, string>) {
  const chunks: Buffer[] = [];
  for (const [path, value] of Object.entries(files)) {
    const header = Buffer.alloc(512);
    header.write("app/" + path);
    header.write("0000644", 100);
    header.write(Buffer.byteLength(value).toString(8).padStart(11, "0"), 124);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write(
      header
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, "0") + "\0 ",
      148
    );
    const data = Buffer.from(value);
    chunks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

function harness() {
  const source = {
    id: "snapshot-old",
    buildSessionId: "source",
    sourceRevision: 3,
    createdAt: new Date(),
    agent: { name: "Dashboard" },
    buildSession: { title: "Dashboard", builtAgentName: "Dashboard" },
    summary: "private prompt",
    archive: fixture({
      "app/page.tsx": "first revision",
      ".env.local": "private token",
      "pgdata/records": "private record",
      "SKILL.md": "private prompt",
      "keys/key.pem": "private certificate",
    }),
  };
  type Share = { title: string; label: string; tokenHash: string; archive: Uint8Array };
  const shares = new Map<string, Share>();
  const snapshots = new Map<string, any>([[source.id, source]]);
  const refs = {
    resolveOwnedAppRef: vi.fn(async (id: string, user: { id: string }) => {
      if (id !== "source" || user.id !== owner.id) throw Object.assign(new Error("Forbidden"), { status: 403 });
      return { buildSessionId: id, agent: { id: "a", deployedUrl: "https://example.invalid" } };
    }),
  };
  const prisma = {
    versionShare: {
      create: async ({ data }: { data: Share }) => shares.set(data.tokenHash, data),
      findUnique: async ({ where }: any) => shares.get(where.tokenHash),
    },
    appSnapshot: {
      findFirst: async ({ where }: any) => {
        const row = snapshots.get(where.id);
        return row && where.OR.some((scope: any) => scope.buildSessionId === row.buildSessionId) ? row : null;
      },
      findMany: async ({ where }: any) => [...snapshots.values()].reverse().filter((row) => row.buildSessionId === where.OR[0].buildSessionId),
    },
  };
  const access = new VersionAccessService(prisma as never, refs as never);
  return { source, shares, snapshots, access, resources: { refs, prisma } as never };
}

describe("read an explicit version", () => {
  it("keeps an independent export after a source change and draft pruning, without user input or runtime data", async () => {
    const { source, access, shares, snapshots } = harness();
    const { token } = await access.share("source", source.id, owner);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(shares.has(token)).toBe(false);
    expect(shares.has(createHash("sha256").update(token).digest("hex"))).toBe(true);
    source.archive.fill(0);
    source.agent.name = "New title";
    snapshots.clear();
    expect(await access.metadata(token)).toEqual({ title: "Dashboard", label: "v3", summary: "Dashboard" });
    const frozen = await access.sharedArchive(token);
    expect(execFileSync("tar", ["-tzf", "-"], { input: frozen, encoding: "utf8" }).trim()).toBe("app/app/page.tsx");
    expect(gunzipSync(frozen).toString()).toContain("first revision");
    expect(gunzipSync(frozen).toString()).not.toContain("private");
    frozen.fill(0);
    expect(gunzipSync(await access.sharedArchive(token)).toString()).toContain("first revision");
  });

  it("never exposes display names derived from the private request", async () => {
    const { source, access } = harness();
    source.agent.name = source.summary;
    const { token } = await access.share("source", source.id, owner);
    expect(await access.metadata(token)).toEqual({ title: "Web app", label: "v3", summary: "Web app" });
  });

  it("returns only the requested owner's text files with relative paths, skipping private files and credentials", async () => {
    const { source, access, snapshots } = harness();
    snapshots.set("latest", { ...source, id: "latest", sourceRevision: 6, archive: fixture({ "index.ts": "different" }) });
    source.archive = fixture({
      "app/page.tsx": "export default () => <div>中文</div>",
      "styles/main.css": "body { margin: 0 }",
      "images/logo.svg": "<svg/>",
      "users.json": "private",
      "uploads/test.js": "private",
      "pgdata/index.ts": "private",
      "data/records.ts": "private",
      "config.ts": 'const accessToken = "very-private-token"',
      "server.ts": "const host = 'postgres:" + "//db:" + "x".repeat(8) + "@example.invalid/db'",
      ".env.js": "private",
      "bundle.ts": "binary\0file",
      "secrets/api.ts": "private",
    });
    await expect(access.code("source", source.id, owner)).resolves.toEqual({
      files: [
        { path: "app/page.tsx", content: "export default () => <div>中文</div>" },
        { path: "styles/main.css", content: "body { margin: 0 }" },
      ],
      truncated: false,
    });
    await expect(access.code("source", "latest", owner)).resolves.toEqual({ files: [{ path: "index.ts", content: "different" }], truncated: false });
  });

  it("bounds file count, individual bytes and total UTF-8 bytes without splitting source", async () => {
    const { source, access } = harness();
    source.archive = fixture(Object.fromEntries(Array.from({ length: 101 }, (_, n) => [n + ".ts", "x"])));
    const many = await access.code("source", source.id, owner);
    expect(many.truncated).toBe(true);
    expect(many.files).toHaveLength(100);
    const unit = "中".repeat(65536);
    source.archive = fixture({ "too-big.ts": unit + "x", ...Object.fromEntries(Array.from({ length: 6 }, (_, n) => [n + ".ts", unit])) });
    const large = await access.code("source", source.id, owner);
    expect(large.truncated).toBe(true);
    expect(large.files).toHaveLength(5);
    expect(large.files.every((item) => item.content === unit && item.path !== "too-big.ts")).toBe(true);
  });

  it("separates live deployment from the later editable draft", async () => {
    const { resources, snapshots, source } = harness();
    snapshots.set("published", { ...source, id: "published", sourceRevision: 4, note: "published @ now" });
    snapshots.set("draft", { ...source, id: "draft", sourceRevision: 5, note: "draft @ now|turn=edit-1" });
    expect((await versions(resources, "source", { user: owner })).versions.slice(0, 2)).toMatchObject([
      { id: "draft", turnId: "edit-1", isCurrent: true, isLive: false },
      { id: "published", isCurrent: false, isLive: true },
    ]);
  });

  it("rejects foreign ownership, mismatched revisions and invalid share tokens", async () => {
    const { access, source, snapshots } = harness();
    await expect(access.code("source", source.id, guest)).rejects.toMatchObject({ status: 403 });
    await expect(access.share("source", source.id, guest)).rejects.toMatchObject({ status: 403 });
    await expect(access.ownedArchive("source", source.id, guest)).rejects.toMatchObject({ status: 403 });
    snapshots.set("foreign", { ...source, id: "foreign", buildSessionId: "other" });
    await expect(access.code("source", "foreign", owner)).rejects.toMatchObject({ status: 404 });
    await expect(access.share("source", "foreign", owner)).rejects.toMatchObject({ status: 404 });
    await expect(access.metadata("bad")).rejects.toMatchObject({ status: 404 });
    await expect(access.sharedArchive("f".repeat(64))).rejects.toMatchObject({ status: 404 });
  });

  it("rejects unsafe archives and credentials embedded in source", async () => {
    for (const input of [Buffer.from("invalid"), fixture({ "../other": "bad" }), fixture({ "app/page.ts": 'const apiKey = "fake-secret"' })]) {
      await expect(exportVersion(input)).rejects.toMatchObject({ status: 422 });
    }
  });
});
