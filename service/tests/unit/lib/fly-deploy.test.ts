import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildIsolatedDeployCopyCommand,
  extractPublicReadinessPathsFromDeliveryManifest,
  generateFlyToml,
  PUBLIC_DEPLOYMENT_STABILITY_WINDOW_MS,
  waitForPublicDeploymentReady,
} from "@/lib/fly-deploy";

describe("public deployment readiness", () => {
  it("uses a 30 second production stability window", () => {
    expect(PUBLIC_DEPLOYMENT_STABILITY_WINDOW_MS).toBe(30_000);
  });

  it("waits through an edge 502 before reporting the app ready", async () => {
    const statuses = [502, 200];
    const result = await waitForPublicDeploymentReady("https://example.test", {
      fetchImpl: async () => new Response(null, { status: statuses.shift() ?? 200 }),
      intervalMs: 1,
      sleep: async () => undefined,
      stabilityWindowMs: 0,
      timeoutMs: 1_000,
    });

    expect(result).toEqual({ attempts: 2, status: 200 });
  });

  it("fails closed when the public edge never becomes healthy", async () => {
    await expect(
      waitForPublicDeploymentReady("https://example.test", {
        fetchImpl: async () => new Response(null, { status: 502 }),
        intervalMs: 1,
        sleep: async () => undefined,
        stabilityWindowMs: 0,
        timeoutMs: 0,
      })
    ).rejects.toThrow("Public deployment did not become ready");
  });

  it("waits until the homepage and declared read API are both ready", async () => {
    const calls: string[] = [];
    let apiAttempts = 0;
    const result = await waitForPublicDeploymentReady("https://example.test", {
      fetchImpl: async (input) => {
        const target = String(input);
        calls.push(target);
        if (target.endsWith("/api/interviews")) {
          apiAttempts += 1;
          return new Response(null, { status: apiAttempts === 1 ? 502 : 200 });
        }
        return new Response(null, { status: 200 });
      },
      intervalMs: 1,
      paths: ["/", "/api/interviews"],
      sleep: async () => undefined,
      stabilityWindowMs: 0,
      timeoutMs: 1_000,
    });

    expect(result).toEqual({ attempts: 2, status: 200 });
    expect(calls).toEqual(["https://example.test/", "https://example.test/api/interviews", "https://example.test/", "https://example.test/api/interviews"]);
  });

  it("requires an uninterrupted stability window and resets it after any failure", async () => {
    const statuses = [200, 200, 502, 200, 200, 200, 200];
    let now = 0;

    const result = await waitForPublicDeploymentReady("https://example.test", {
      fetchImpl: async () => new Response(null, { status: statuses.shift() ?? 200 }),
      intervalMs: 10,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      stabilityWindowMs: 30,
      timeoutMs: 100,
    });

    expect(result).toEqual({ attempts: 7, status: 200 });
    expect(now).toBe(60);
  });

  it("extracts only safe read-only same-origin probes from the delivery manifest", () => {
    const paths = extractPublicReadinessPathsFromDeliveryManifest(
      JSON.stringify({
        version: 1,
        persistence: [
          { read: { method: "GET", url: "/api/interviews" } },
          { read: { method: "POST", url: "/api/unsafe" } },
          { read: { method: "GET", url: "https://elsewhere.test/api" } },
          { read: { method: "GET", url: "/api/items/{{probeToken}}" } },
        ],
      })
    );

    expect(paths).toEqual(["/", "/api/interviews"]);
  });

  it("adds a Fly HTTP health check for rolling deployments", () => {
    const config = generateFlyToml("atoms-test", "hkg");

    expect(config).toContain("[[http_service.checks]]");
    expect(config).toContain('path = "/"');
    expect(config).toContain('memory = "1024mb"');
  });
});

describe("buildIsolatedDeployCopyCommand", () => {
  it("uses a symlink-preserving copy and removes live-preview artifacts", () => {
    const cmd = buildIsolatedDeployCopyCommand("/home/user/app", "/tmp/atoms-deploy-s123");

    expect(cmd).toContain("rsync -a --delete --exclude='frontend/dist' --exclude='backend/dist' --exclude='dist' --exclude='.next' --exclude='pgdata' '/home/user/app'/ '/tmp/atoms-deploy-s123'/");
    expect(cmd).toContain("tar -C '/home/user/app' --exclude='./pgdata' --exclude='./.next' --exclude='./frontend/dist' --exclude='./backend/dist' --exclude='./dist' -cf - .");
    expect(cmd).not.toContain("cp -aL");
    expect(cmd).not.toContain(" -l ");
    expect(cmd).toContain("[ -L '/tmp/atoms-deploy-s123'/node_modules ]");
    expect(cmd).toContain("realpath '/home/user/app'/node_modules");
    expect(cmd).not.toContain("cp -a '/home/user/app' '/tmp/atoms-deploy-s123'");
    expect(cmd).toContain("test -d '/tmp/atoms-deploy-s123'");
  });

  it("quotes paths safely for shell execution", () => {
    const cmd = buildIsolatedDeployCopyCommand("/home/user/app with 'quote'", "/tmp/atoms-deploy with 'quote'");

    expect(cmd).toContain("'\\''quote'\\'''");
  });

  it.each([true, false])("keeps .bin symlinks and excludes runtime data (force tar fallback: %s)", (fallback) => {
    const root = mkdtempSync(join(tmpdir(), "atoms-copy-"));
    try {
      const workDir = join(root, "app");
      const buildDir = join(root, "deploy");
      mkdirSync(join(workDir, "node_modules", "vite", "bin"), {
        recursive: true,
      });
      mkdirSync(join(workDir, "node_modules", ".bin"), { recursive: true });
      mkdirSync(join(workDir, "frontend", "dist"), { recursive: true });
      mkdirSync(join(workDir, "pgdata"), { recursive: true });
      writeFileSync(join(workDir, "frontend", "dist", "index.html"), "live-preview");
      writeFileSync(join(workDir, "pgdata", "db"), "live-db");
      writeFileSync(join(workDir, "node_modules", "vite", "bin", "vite.js"), "#!/usr/bin/env node\n");
      symlinkSync("../vite/bin/vite.js", join(workDir, "node_modules", ".bin", "vite"));

      const command = buildIsolatedDeployCopyCommand(workDir, buildDir);
      execFileSync("bash", ["-c", fallback ? command.replace("if command -v rsync >/dev/null 2>&1", "if false") : command]);

      const viteBin = join(buildDir, "node_modules", ".bin", "vite");
      expect(lstatSync(viteBin).isSymbolicLink()).toBe(true);
      expect(readlinkSync(viteBin)).toBe("../vite/bin/vite.js");
      expect(existsSync(join(buildDir, "frontend", "dist"))).toBe(false);
      expect(existsSync(join(buildDir, "pgdata"))).toBe(false);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("materializes only a root node_modules symlink", () => {
    const root = mkdtempSync(join(tmpdir(), "atoms-copy-"));
    try {
      const workDir = join(root, "app");
      const buildDir = join(root, "deploy");
      const sharedNodeModules = join(root, "shared-node_modules");
      mkdirSync(workDir, { recursive: true });
      mkdirSync(join(sharedNodeModules, "next", "dist", "bin"), {
        recursive: true,
      });
      mkdirSync(join(sharedNodeModules, ".bin"), { recursive: true });
      writeFileSync(join(sharedNodeModules, "next", "dist", "bin", "next"), "#!/usr/bin/env node\nrequire('@/server/require-hook')\n");
      symlinkSync("../next/dist/bin/next", join(sharedNodeModules, ".bin", "next"));
      symlinkSync(sharedNodeModules, join(workDir, "node_modules"));

      execFileSync("bash", ["-lc", buildIsolatedDeployCopyCommand(workDir, buildDir)]);

      expect(lstatSync(join(buildDir, "node_modules")).isSymbolicLink()).toBe(false);
      const nextBin = join(buildDir, "node_modules", ".bin", "next");
      expect(lstatSync(nextBin).isSymbolicLink()).toBe(true);
      expect(readlinkSync(nextBin)).toBe("../next/dist/bin/next");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});
