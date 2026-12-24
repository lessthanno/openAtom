import { beforeEach, describe, expect, it, vi } from "vitest";
import { projectCoverJpeg, projectCovers, saveProjectCover } from "@/lib/project-cover";
import { runBrowserDeliveryGate } from "@/lib/browser-delivery-gate";
import { StudioGateService } from "@/modules/app/studio-gate.service";
import { SessionService } from "@/modules/session/session.service";
import { SessionRepository } from "@/modules/session/session.repository";
import { SessionController } from "@/modules/session/session.controller";
import { BROWSER_DELIVERY_GATE_SOURCE } from "@/modules/app/browser-delivery-gate-source";

vi.mock("@/modules/app/studio-preview-readiness", () => ({ verifyStudioPreviewReadiness: async () => ({ status: "ready" }) }));
vi.mock("@/modules/app/gates/public-assets", () => ({ verifyPublicPreviewAssets: async () => [] }));

const redis = vi.hoisted(() => ({ set: vi.fn(), mget: vi.fn() }));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => redis }));

// Header fixtures mirror the 384x240 baseline JPEG produced by Chromium
// Canvas, including its optional APP2 color profile.
const fixture = (width = 384, profile = false) => Buffer.concat([
  Buffer.from([255, 216]),
  ...(profile ? [Buffer.from([255, 226, 0, 16]), Buffer.from("ICC_PROFILE\0\x01\x01", "binary")] : []),
  Buffer.from([255, 192, 0, 17, 8, 0, 240, width >> 8, width & 255, 3, 1, 34, 0, 2, 17, 1, 3, 17, 1]),
  Buffer.from([255, 218, 0, 12, 3, 1, 0, 2, 17, 3, 17, 0, 63, 0, 127, 255, 217]),
]).toString("base64");
const jpeg = fixture();
const cache = new Map<string, string>();
beforeEach(() => {
  cache.clear();
  redis.set.mockReset().mockImplementation(async (key, value) => cache.set(key, value));
  redis.mget.mockReset().mockImplementation(async (...keys: string[]) => keys.map(key => cache.get(key) ?? null));
});

describe("private static project covers", () => {
  it("accepts a bounded jpeg, strips ICC, and rejects metadata, invalid dimensions and arbitrary URLs", () => {
    expect(projectCoverJpeg(fixture(384, true))).toBe(jpeg);
    const comment = Buffer.from(fixture(384, true), "base64");
    comment[3] = 254;
    for (const input of [comment.toString("base64"), fixture(65535), jpeg + "AAAA", "/9j/" + "A".repeat(32768), "https://example.test", "<svg/>"]) {
      expect(projectCoverJpeg(input)).toBeNull();
    }
  });

  it("does not share a cover across users, projects or newer snapshots", async () => {
    const update = vi.fn();
    await saveProjectCover({ appSnapshot: { update } } as never, "owner", "sid", "s1", jpeg);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "s1", buildSessionId: "sid", buildSession: { userId: "owner" }, note: { startsWith: "draft @" } },
      select: { id: true },
    }));
    expect(redis.set).not.toHaveBeenCalled();
    const bytes = update.mock.calls[0][0].data.cover.upsert.create.jpeg;
    const images = await projectCovers("owner", [{ id: "sid", appSnapshots: [{ id: "s1", cover: { jpeg: bytes } }] }]);
    expect(images.get("sid")).toBe("data:image/jpeg;base64," + jpeg);
    expect(redis.mget).not.toHaveBeenCalled();
    for (const [user, id, snapshot] of [["visitor", "sid", "s1"], ["owner", "other", "s1"], ["owner", "sid", "s2"]]) {
      expect((await projectCovers(user, [{ id, appSnapshots: [{ id: snapshot }] }])).size).toBe(0);
    }
    redis.mget.mockRejectedValueOnce(new Error("offline"));
    expect((await projectCovers("owner", [{ id: "sid", appSnapshots: [{ id: "s1" }] }])).size).toBe(0);
  });

  it("only fetches covers on request and uses the owned release record for publication", async () => {
    const published = { creatorId: "owner", status: "PUBLISHED", deployedUrl: "https://app.fly.dev" };
    const rows = [
      { id: "sid", appSnapshots: [{ id: "s1" }], publishedAgent: published },
      { id: "draft", builtAgentUrl: "https://untrusted.fly.dev" },
      { id: "other", publishedAgent: { ...published, creatorId: "visitor" } },
      { id: "preview", publishedAgent: { ...published, deployedUrl: "https://sandbox.e2b.app" } },
    ];
    const findMany = vi.fn(async () => rows);
    const repo = new SessionRepository({ buildSession: { findMany } } as never);
    const controller = new SessionController(new SessionService(repo));
    const user = { id: "owner" } as never;
    redis.mget.mockResolvedValueOnce([jpeg]);
    expect((await controller.list(user)).sessions[0].coverUrl).toBeNull();
    expect(redis.mget).not.toHaveBeenCalled();
    const { sessions } = await controller.list(user, "1");
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "owner" } }));
    expect(findMany.mock.calls[1]).toMatchObject([{ select: { appSnapshots: { select: { cover: { select: { jpeg: true } } } } } }]);
    expect(sessions.map(row => row.published)).toEqual([true, false, false, false]);
    expect(sessions[0].coverUrl).toBe("data:image/jpeg;base64," + jpeg);
    expect(sessions[1].coverUrl).toBeNull();
    expect(redis.mget).toHaveBeenCalledTimes(1);
  });

  it("takes the cover before probes and only in the final browser gate", () => {
    const code = BROWSER_DELIVERY_GATE_SOURCE;
    expect(code).toContain('process.argv[5] !== "--project-cover"');
    expect(code).toContain('gateMode !== "all"');
    expect(code.indexOf("await captureProjectCover(page, origin)")).toBeGreaterThan(code.indexOf("await startProbeWorkspace(manifestPath)"));
    expect(code.indexOf("await captureProjectCover(page, origin)")).toBeLessThan(code.indexOf("for (const probe of needsInteraction"));
  });

  it.each([200, 500])("keeps the image separate from reported gate evidence (HTTP %i)", async (documentStatus) => {
    const encoded = Buffer.from(JSON.stringify({
      version: 1, previewUrl: "https://preview.test", projectCover: jpeg, documentStatus,
      bodyWidth: 1280, bodyHeight: 800, visibleTextLength: 32, hydrated: true,
      mainWidth: 640, mainHeight: 300, mainVisibleTextLength: 28, stuckLoading: [],
      consoleErrors: [], pageErrors: [], requestFailures: [], badResponses: [],
      interactions: [], downloads: [], persistence: [],
    })).toString("base64url");
    const run = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "ATOMS_DELIVERY_EVIDENCE=" + encoded, stderr: "" });
    const receive = vi.fn();
    const gate = new StudioGateService();
    const report = await gate.evaluateStudioBuildGate(
      { gate: "browser", beforeSnapshot: { files: [] }, afterSnapshot: { files: [] } } as never,
      { commands: { run } } as never,
      { workDir: "/example", previewUrl: "https://preview.test" } as never,
      "static page", undefined, receive
    );
    expect(run.mock.calls[0][0]).toMatch(/'all' --project-cover$/);
    expect(report.status).toBe(documentStatus === 200 ? "passed" : "failed");
    expect(JSON.stringify(report)).not.toContain(jpeg);
    if (documentStatus === 200) expect(receive).toHaveBeenCalledWith(jpeg);
    else expect(receive).not.toHaveBeenCalled();
  });

  it("does not expose serialized screenshots in verification failures", async () => {
    const result = await runBrowserDeliveryGate({
      previewUrl: "https://preview.test",
      sourceByPath: {},
      execute: async () => ({ exitCode: 1, stdout: "timeout\nATOMS_DELIVERY_EVIDENCE=bad" + jpeg + "\n" + "A".repeat(200), stderr: "" }),
    });
    expect(result.ok).toBe(false);
    expect(result.issues.join(" ")).toContain("timeout");
    expect(result.issues.join(" ")).not.toMatch(/ATOMS_DELIVERY|AAAAA|\/9j\//);
  });
});
