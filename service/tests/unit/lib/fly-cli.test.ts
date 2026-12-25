import { execFileSync } from "node:child_process";
import { mkdir, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runtimeArchiveCommand, createFlyCli, deployToFly, ensureDataVolume, ensureFlyApp, ensurePublicAddresses, type FlyCli } from "@/lib/fly-cli";

function scriptedFly(replies: Record<string, { exitCode?: number; output?: string }>): FlyCli & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async run(args) {
      const line = args.join(" ");
      calls.push(line);
      const key = Object.keys(replies).find((prefix) => line.startsWith(prefix));
      const reply = key ? replies[key] : {};
      return { exitCode: reply.exitCode ?? 0, output: reply.output ?? "" };
    },
  };
}

describe("fly publish steps", () => {
  it("reuses the existing volume so a re-publish keeps the app's data", async () => {
    const fly = scriptedFly({ "volumes list": { output: '[{"name":"app_data","region":"sin","state":"created","attached_machine_id":"m1"}]' } });
    await ensureDataVolume(fly, "atoms-1", "sin");
    expect(fly.calls).toEqual(["volumes list --app atoms-1 --json"]);
  });

  it("creates a volume when only a destroyed one or another region's exists", async () => {
    const fly = scriptedFly({
      "volumes list": { output: '[{"name":"app_data","region":"sin","state":"pending_destroy"},{"name":"app_data","region":"nrt","state":"created"}]' },
    });
    await ensureDataVolume(fly, "atoms-1", "sin");
    expect(fly.calls[1]).toContain("volumes create app_data");
  });

  it("allocates only the public addresses that are missing", async () => {
    const fly = scriptedFly({ "ips list": { output: '[{"Type":"shared_v4"}]' } });
    await ensurePublicAddresses(fly, "atoms-1");
    expect(fly.calls.slice(1)).toEqual(["ips allocate-v6 --app atoms-1"]);
  });

  it("rejects an app name that belongs to another organisation", async () => {
    const fly = scriptedFly({ "apps create": { exitCode: 1, output: "Name has already been taken" }, status: { exitCode: 1 } });
    await expect(ensureFlyApp(fly, "atoms-1", "me")).rejects.toThrow("Name has already been taken");
  });

  it("reuses an app left behind by a cancelled publish", async () => {
    const fly = scriptedFly({ "apps create": { exitCode: 1, output: "Name has already been taken" }, status: { exitCode: 0 } });
    await expect(ensureFlyApp(fly, "atoms-1", "me")).resolves.toBe("existing");
  });

  it("surfaces the end of the deploy log when the build fails", async () => {
    const fly = scriptedFly({ deploy: { exitCode: 1, output: "Error: out of memory" } });
    await expect(deployToFly(fly, "atoms-1", "/tmp", vi.fn())).rejects.toThrow("out of memory");
  });
});

describe("createFlyCli", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "fly-cli-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  async function fakeBinary(script: string) {
    const file = path.join(dir, "flyctl");
    await writeFile(file, `#!/bin/sh\n${script}\n`);
    await chmod(file, 0o755);
    return file;
  }

  it("redacts the token from output and hides other service secrets from the child", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "model-secret");
    const binary = await fakeBinary(`echo "token=$FLY_API_TOKEN"; env > "${dir}/env"`);
    const result = await createFlyCli("fly-secret", binary).run(["version"]);
    expect(result.output).toBe("token=[REDACTED]\n");
    expect(await readFile(path.join(dir, "env"), "utf8")).not.toContain("model-secret");
    vi.unstubAllEnvs();
  });

  it("passes arguments without a shell", async () => {
    const binary = await fakeBinary('printf "%s" "$1"');
    const result = await createFlyCli("t", binary).run(["$(whoami); rm -rf /"]);
    expect(result.output).toBe("$(whoami); rm -rf /");
  });

  it("stops the child when the publish is cancelled", async () => {
    const binary = await fakeBinary("exec sleep 20");
    const abort = new AbortController();
    const run = createFlyCli("t", binary).run(["deploy"], { signal: abort.signal });
    abort.abort();
    await expect(run).rejects.toThrow(/abort/i);
  });

  it("explains a missing flyctl", async () => {
    await expect(createFlyCli("t", path.join(dir, "missing")).run(["version"])).rejects.toThrow("flyctl");
  });
});

it.each([true, false])("packages runtime files safely (installed lock: %s)", async (locked) => {
  const root = await mkdtemp(path.join(tmpdir(), "publish-test-"));
  try {
    const cwd = path.join(root, "site");
    const packages = { "node_modules/@tools/compiler": { dev: true }, "node_modules/db": {} };
    for (const name of Object.keys(packages)) {
      await mkdir(path.join(cwd, name), { recursive: true });
      await writeFile(path.join(cwd, name, "main.js"), "ok");
    }
    for (const dir of ["node_modules/db/dist", "frontend/dist", "backend/dist", "pgdata"]) {
      await mkdir(path.join(cwd, dir), { recursive: true });
      await writeFile(path.join(cwd, dir, "entry"), "test");
    }
    if (locked) await writeFile(path.join(cwd, "node_modules/.package-lock.json"), JSON.stringify({ packages }));
    for (const name of [".env.local", ".env", ".npmrc"]) await writeFile(path.join(cwd, name), "");
    execFileSync("sh", ["-c", runtimeArchiveCommand("../out.tgz")], { cwd });
    const files = execFileSync("tar", ["-tzf", "../out.tgz"], { cwd, encoding: "utf8" });
    expect(files.includes("@tools/compiler/main.js")).toBe(!locked);
    expect(files).toContain("db/main.js");
    expect(files).toContain("node_modules/db/dist/entry");
    expect(files).toContain("frontend/dist/entry");
    expect(files).toContain("backend/dist/entry");
    expect(files).not.toMatch(/pgdata|\.env|\.npmrc/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
