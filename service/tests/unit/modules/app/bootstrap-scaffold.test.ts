import { posix } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { ensureFreshStudioScaffold } from "../../../../src/modules/app/turn/fresh-dev-starter";

const app = "/home/user/app";
const dir = Symbol("directory");
const link = Symbol("symlink");
type Entry = string | typeof dir | typeof link;

// Run the actual inspection and swap scripts against a memory-only sandbox.
// The legacy fixture carries precomputed digests instead of old template bytes.
function fixture(legacy = false) {
  const tree = new Map<string, Entry>();
  function put(path: string, value: Entry) {
    const parent = posix.dirname(path);
    if (parent !== path && !tree.has(parent)) put(parent, dir);
    tree.set(path, value);
  }
  put(app, dir);
  let onInstall = () => {};
  let failSwap = false;
  const renameSync = vi.fn((from: string, to: string) => {
    if (failSwap && to === app && !from.endsWith("-original")) throw new Error("swap failed");
    for (const [name, data] of [...tree]) {
      if (name !== from && !name.startsWith(from + "/")) continue;
      tree.set(to + name.slice(from.length), data);
      tree.delete(name);
    }
  });
  const fs = {
    lstatSync: (path: string) =>
      tree.has(path)
        ? {
            isDirectory: () => tree.get(path) === dir,
            isFile: () => typeof tree.get(path) === "string",
            size: 10,
          }
        : undefined,
    readdirSync: (path: string) =>
      [...tree.keys()].filter((key) => posix.dirname(key) === posix.normalize(path).replace(/\/$/, "")).map((key) => posix.basename(key)),
    readFileSync: (path: string) => tree.get(path),
    renameSync,
  };
  const write = vi.fn(async (entries: { path: string; data: string }[]) => {
    for (const { path, data } of entries) put(path, data);
  });
  const run = vi.fn(async (command: string) => {
    let stdout = "";
    if (command.startsWith("node -e '")) {
      const script = command.slice("node -e '".length, -1);
      if (legacy && run.mock.calls.length === 1) {
        const hashes: Record<string, string[]> = JSON.parse(script.match(/const legacy = (.*);/)![1]);
        for (const [name, [digest]] of Object.entries(hashes)) {
          if (!tree.has(app + "/" + name)) put(app + "/" + name, digest);
        }
        put(app + "/node_modules", dir);
      }
      runInNewContext(script, {
        console: {
          log: (value: string) => {
            stdout = value;
          },
        },
        require: (name: string) =>
          name === "node:fs"
            ? fs
            : {
                createHash: () => ({ update: (digest: string) => ({ digest: () => digest }) }),
              },
      });
    } else if (command.startsWith("cd ")) {
      expect(command).toContain("npm ci --ignore-scripts");
      onInstall();
      const stage = command.split(" ")[1];
      for (const pkg of ["vite", "hono", "tsx"]) put(stage + "/node_modules/" + pkg + "/package.json", "{}");
    } else {
      expect(command).toMatch(/^mkdir -m 700 \/home\/user\/\.atoms-starter-/);
    }
    return { exitCode: 0, stdout };
  });
  return {
    put,
    tree,
    run,
    write,
    renameSync,
    duringInstall: (fn: () => void) => {
      onInstall = fn;
    },
    failSwap: () => {
      failSwap = true;
    },
    bootstrap: (path = app) => ensureFreshStudioScaffold({ commands: { run }, files: { write } } as never, path),
  };
}

describe("fresh E2B scaffold", () => {
  it.each([true, false])("installs a complete starter once (legacy = %s)", async (legacy) => {
    const sandbox = fixture(legacy);
    await sandbox.bootstrap();
    expect(sandbox.tree.get(app + "/package.json")).toContain("vite");
    expect(sandbox.tree.get(app + "/backend/src/index.ts")).toContain("hono");
    expect(sandbox.tree.has(app + "/app/page.tsx")).toBe(false);
    if (legacy) expect([...sandbox.tree.keys()].some((name) => name.endsWith("-original/app/page.tsx"))).toBe(true);
    sandbox.put(app + "/frontend/src/App.tsx", "user code");
    await sandbox.bootstrap();
    expect(sandbox.tree.get(app + "/frontend/src/App.tsx")).toBe("user code");
    expect(sandbox.write).toHaveBeenCalledTimes(1);
    expect(sandbox.write.mock.calls[0][0].every(({ path }) => /^\/home\/user\/\.atoms-starter-[\da-f-]+\//.test(path))).toBe(true);
  });

  it.each(["SKILL.md", ".env", "pgdata/data", "lib/db.ts", "app/page.tsx", "app/new.tsx"])("protects %s", async (name) => {
    const sandbox = fixture(true);
    sandbox.put(app + "/" + name, "user data");
    await expect(sandbox.bootstrap()).rejects.toThrow("Refusing");
    expect(sandbox.write).not.toHaveBeenCalled();
    expect(sandbox.tree.get(app + "/" + name)).toBe("user data");
  });

  it("rejects unexpected paths and symlinks", async () => {
    const sandbox = fixture(true);
    await expect(sandbox.bootstrap("/home/user/other")).rejects.toThrow("Unexpected");
    expect(sandbox.run).not.toHaveBeenCalled();
    sandbox.put(app + "/lib/db.ts", link);
    await expect(sandbox.bootstrap()).rejects.toThrow("Refusing");
    expect(sandbox.write).not.toHaveBeenCalled();
  });

  it("checks again if data appears during install", async () => {
    const sandbox = fixture(true);
    sandbox.duringInstall(() => sandbox.put(app + "/pgdata/file", "data"));
    await expect(sandbox.bootstrap()).rejects.toThrow("precondition");
    expect(sandbox.renameSync).not.toHaveBeenCalled();
    expect(sandbox.tree.get(app + "/pgdata/file")).toBe("data");
  });

  it("leaves the original in place if npm fails", async () => {
    const sandbox = fixture(true);
    sandbox.duringInstall(() => {
      throw new Error("npm failed");
    });
    await expect(sandbox.bootstrap()).rejects.toThrow("npm failed");
    expect(sandbox.renameSync).not.toHaveBeenCalled();
    expect(sandbox.tree.has(app + "/app/page.tsx")).toBe(true);
  });

  it("restores the original if the directory swap fails", async () => {
    const sandbox = fixture(true);
    sandbox.failSwap();
    await expect(sandbox.bootstrap()).rejects.toThrow("swap failed");
    expect(sandbox.tree.has(app + "/app/page.tsx")).toBe(true);
  });
});
