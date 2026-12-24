import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { restoreSandboxFromSid } from "@/modules/app/snapshots/restore-source";
import { restoreRuntime } from "@/modules/app/preview/restore-runtime";

const mocks = vi.hoisted(() => ({
  ready: vi.fn(),
  mark: vi.fn(),
  current: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@/modules/app/studio-restore-lock", () => ({ withStudioRestoreMutex: (_key: string, fn: () => unknown) => fn() }));
vi.mock("@/modules/app/studio-turn-support", () => ({ PREVIEW_DEV_COMMAND: "start-preview" }));
vi.mock("@/modules/app/studio-preview-readiness", () => ({
  verifyStudioPreviewReadiness: async () => ({ status: "ready" }),
  waitForStudioPreviewReadiness: mocks.ready,
}));
vi.mock("@/lib/app-runtime", () => ({
  loadAppRuntimeEnv: () => ({}),
  AppRuntimeError: class extends Error {},
  runCaptured: (box: typeof sandbox, command: string) => box.commands.run(command),
}));
vi.mock("@/lib/runtime-redis", () => ({ getRuntimeRedis: () => ({}) }));
vi.mock("@/lib/e2b-sessions", () => ({
  claimStudioRuntimeAdmission: async () => 1,
  markSessionStateIfCurrent: mocks.mark,
}));
vi.mock("@/modules/app/studio-runtime-lease", () => ({
  acquireStudioRuntimeLease: async () => ({ isCurrent: mocks.current, release: async () => true }),
  studioRuntimeLeaseKey: () => "session",
  StudioRuntimeLeaseLostError: class extends Error {},
}));
vi.mock("e2b", () => ({ Sandbox: { connect: async () => ({ setTimeout: async () => {} }), create: mocks.create } }));

let root: string;
let failInstall: boolean;
const local = (file: string) => file.replaceAll("/home/user", root);
const read = (file: string) => readFileSync(join(root, "app", file), "utf8");
const starts: string[] = [];
const sandbox = {
  files: {
    write: async (path: string, bytes: ArrayBuffer) => writeFileSync(local(path), new Uint8Array(bytes)),
    read: async (path: string) => readFileSync(local(path), "utf8"),
  },
  commands: {
    async run(command: string) {
      if (command.startsWith("pkill ")) {
        const pattern = command.match(/^pkill -f '([^']+)'/)?.[1];
        if (!pattern || new RegExp(pattern).test(command)) throw Error("The stop command targets its own shell");
        return { exitCode: 0 };
      }
      if (command.includes("npm install")) return { exitCode: failInstall ? 1 : 0 };
      if (command === "start-preview") {
        starts.push(read("page.tsx"));
        return { exitCode: 0 };
      }
      if (!command.includes("/home/user/")) throw Error("Unexpected command");
      const shell = command.replaceAll('Path("/home/user/app")', 'Path("../app")').replaceAll("/home/user/", "./");
      execFileSync("bash", ["-ec", shell], { cwd: root });
      return { exitCode: 0 };
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  starts.length = 0;
  failInstall = false;
  mocks.ready.mockResolvedValue({ status: "ready" });
  mocks.mark.mockResolvedValue(true);
  root = mkdtempSync(join(process.cwd(), "tests", "restore-"));
  mkdirSync(join(root, "app/pgdata"), { recursive: true });
  writeFileSync(join(root, "app/page.tsx"), "current");
  writeFileSync(join(root, "app/pgdata/items"), "saved");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function restore() {
  const archive = execFileSync("python3", [
    "-I",
    "-c",
    `
import io, sys, tarfile
with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as out:
    for name, value in [("app/package.json", b"{}"), ("app/page.tsx", b"version"), ("app/./pgdata/items", b"old")]:
        member = tarfile.TarInfo(name)
        member.size = len(value)
        out.addfile(member, io.BytesIO(value))
`,
  ]);
  const resources = {
    prisma: { appSnapshot: { findFirst: async () => ({ archive }) }, buildSession: { findFirst: async () => null } },
    runtime: { installPreviewProxyRuntime: async () => {} },
  };
  return restoreSandboxFromSid(resources as never, sandbox as never, "version", undefined, "user");
}

it("switches source in place while retaining the original database directory even with a legacy archive", async () => {
  const db = join(root, "app/pgdata");
  const inode = statSync(db).ino;
  expect(await restore()).toMatchObject({ restored: true });
  expect(starts).toEqual(["version"]);
  expect(read("pgdata/items")).toBe("saved");
  expect(statSync(db).ino).toBe(inode);
  expect(readdirSync(root)).toEqual(["app"]);
});

it("leaves the existing app online if dependency installation fails", async () => {
  failInstall = true;
  expect(await restore()).toMatchObject({ restored: false });
  expect(starts).toEqual([]);
  expect(read("page.tsx")).toBe("current");
  expect(read("pgdata/items")).toBe("saved");
  expect(readdirSync(root)).toEqual(["app"]);
});

it("rolls back both the old app and data when a failed startup already changed rows", async () => {
  mocks.ready.mockImplementationOnce(async () => {
    writeFileSync(join(root, "app/pgdata/items"), "failed migration");
    return { status: "http-error" };
  });
  expect(await restore()).toMatchObject({ restored: false });
  expect(starts).toEqual(["version", "current"]);
  expect(read("page.tsx")).toBe("current");
  expect(read("pgdata/items")).toBe("saved");
  expect(readdirSync(root)).toEqual(["app"]);
});

it.each([true, false])("restores the previous status only while still holding the runtime lease (%s)", async (current) => {
  mocks.current.mockResolvedValue(current);
  const session = { sessionId: "sid", sandboxId: "vm", state: "active", turnCount: 1 };
  const resources = {
    refs: { resolveRuntimeSessionRef: async () => ({ session, buildSessionId: "build" }), findRestorableSnapshotId: async () => "version" },
    snapshots: { restoreSandboxFromSid: async () => ({ restored: false }) },
    log: { error: vi.fn() },
  };
  await expect(restoreRuntime(resources as never, "build", { restoreFromSid: "version" }, { user: { id: "user" } })).rejects.toMatchObject({ status: 500 });
  expect(mocks.mark.mock.calls).toEqual(
    current
      ? [
          ["sid", "restoring", "vm"],
          ["sid", "active", "vm"],
        ]
      : [["sid", "restoring", "vm"]]
  );
  expect(mocks.create).not.toHaveBeenCalled();
});
