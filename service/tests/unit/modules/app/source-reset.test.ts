import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { excludeStudioData, resetStudioSource } from "@/modules/app/snapshots/source-reset";
import { confirmSandboxLoss, isConfirmedSandboxLoss } from "@/modules/app/studio-sandbox-recovery";
import { redisLogTerminalStatus } from "@/modules/app/turn/turn-lifecycle";
import { validateStudioCheckpointSnapshot } from "@/modules/app/studio-checkpoint-recovery";
import { checkPreviewCommand, dispatchStudioSandboxTool } from "@/lib/agent-loop/sandbox-tools";
import { SessionService } from "@/modules/session/session.service";

it("restores code while keeping current data even with a legacy archive containing pgdata", () => {
  const root = mkdtempSync(join(tmpdir(), "source-restore-test-"));
  const run = (cmd: string) => execFileSync("bash", ["-ec", cmd], { cwd: root });
  try {
    for (const d of ["old/app", "app"]) mkdirSync(join(root, d, "pgdata"), { recursive: true });
    writeFileSync(join(root, "old/app/page.tsx"), "v1");
    writeFileSync(join(root, "old/app/pgdata/rows"), "stale data");
    writeFileSync(join(root, "app/pgdata/rows"), "saved rows");
    writeFileSync(join(root, "app/.old-cache"), "stale");
    run("tar -czf version.tgz -C old app");
    const reset = resetStudioSource.replaceAll("/home/user/app", "./app");
    expect(reset).not.toContain("/home/user");
    run(reset);
    expect(existsSync(join(root, "app/.old-cache"))).toBe(false);
    run("tar " + excludeStudioData + " -xzf version.tgz");
    expect(readFileSync(join(root, "app/page.tsx"), "utf8")).toBe("v1");
    expect(readFileSync(join(root, "app/pgdata/rows"), "utf8")).toBe("saved rows");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("does not hydrate database paths from the checkpoint or include them in reads", async () => {
  expect(() => validateStudioCheckpointSnapshot({ id: "workspace:test", files: [{ path: "pgdata/private" }] })).toThrow(/unsafe path/);
  const session = { workDir: "/home/user/app" } as never;
  await expect(dispatchStudioSandboxTool({} as never, session, "Read", { file_path: "app/../pgdata/rows" })).rejects.toThrow(/private/);
});

it("does not abandon the database on a timeout or transport failure", () => {
  expect(isConfirmedSandboxLoss(new Error("SandboxNotFound"))).toBe(true);
  expect(isConfirmedSandboxLoss(new Error("Sandbox timeout"))).toBe(false);
  expect(isConfirmedSandboxLoss(new Error("Sandbox is unreachable"))).toBe(false);
});

it("preserves failed and cancelled outcomes when reaping stale locks", () => {
  const events = [
    { data: { type: "turn_completed", turnId: "A", terminalStatus: "failed" } },
    { data: { __turnEnd: true, turnId: "B", terminalStatus: "cancelled" } },
  ];
  expect(redisLogTerminalStatus(events, "A")).toBe("failed");
  expect(redisLogTerminalStatus(events, "B")).toBe("cancelled");
  expect(redisLogTerminalStatus(events, "C")).toBeNull();
  expect(redisLogTerminalStatus([{ data: { __turnEnd: true, error: "owner lost" } }], "D")).toBe("failed");
});

it("shows a saved project name instead of placeholder text in My projects", async () => {
  const service = new SessionService({
    listForUser: async () => [{ id: "project", builtAgentId: "agent", title: "First request", builtAgentName: "untitled" }],
    findAgentsByIds: async () => [{ id: "agent", name: "Field notes", productType: "web", status: "DRAFT" }],
  } as never);
  expect((await service.list({ id: "owner" } as never)).sessions[0]?.builtAgentName).toBe("Field notes");
});

it("checks the sandbox before replacing its data-bearing runtime", async () => {
  expect(await confirmSandboxLoss(async () => ({ state: "paused" }))).toBe(false);
  expect(await confirmSandboxLoss(async () => Promise.reject(new Error("network timeout")))).toBe(false);
  expect(await confirmSandboxLoss(async () => Promise.reject(new Error("SandboxNotFoundError")))).toBe(true);
});

it.each(["curl -X POST http://localhost:3000/api/items", "curl -sS -d '{}' localhost:3000", "curl --json '{}' localhost:3000", "node -e 'fetch(url,{method: \"POST\"})'", "python -c 'requests.delete(url)'", "wget --post-data=x localhost:3000"])("blocks mutation smoke checks before running Bash: %s", async command => {
  await expect(dispatchStudioSandboxTool({} as never, { workDir: "/home/user/app" } as never, "Bash", {command})).rejects.toThrow(/isolated verification/);
});
it("keeps read-only preview checks and compilation available", () => {
  checkPreviewCommand("curl -sS -o /tmp/p.html -w '%{http_code}' http://localhost:3000/");
  checkPreviewCommand("npx tsc --noEmit");
});

it("returns route type errors during the edit before consuming another repair attempt", async () => {
  const sandbox = {
    files: { read: async () => "before", write: async () => {} },
    commands: { run: async (cmd: string) => ({ stdout: cmd.includes("tsc --noEmit")
      ? "backend/src/routes.ts(33,24): error TS2339: missing field\nfrontend/src/App.tsx(1,1): error TS2322: unrelated" : "" }) },
  };
  const output = await dispatchStudioSandboxTool(sandbox as never, {workDir: "/home/user/app"} as never, "Edit", {
    file_path: "/home/user/app/backend/src/routes.ts", old_string: "before", new_string: "after",
  });
  expect(output).toContain("TS2339");
  expect(output).not.toContain("unrelated");
});
