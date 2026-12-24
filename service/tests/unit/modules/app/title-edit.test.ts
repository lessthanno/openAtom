import { expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStudioImplementationPrompt } from "@/modules/app/studio-implementation-prompts";
import { meaningfulProjectName } from "@/modules/app/studio-project-title";
import { captureStudioWorkspaceSnapshot } from "@/modules/app/studio-workspace-snapshot";
import { StudioPreviewRuntimeService } from "@/modules/app/studio-preview-runtime.service";
import { onlyInstallationLockChanged } from "@/modules/app/turn/verification-proof";

const prompt = (userMessage: string, directPatchMode = true) => buildStudioImplementationPrompt({
  directPatchMode, userMessage, isBugFixIteration: false, lastImplSummary: "", persistenceRequired: true,
  implementationContext: "Full brief", messageForClaude: userMessage,
});

it("names a new app and limits only explicit follow-up heading edits", () => {
  expect(meaningfulProjectName("@Design 帮我做一个叫「竹里小账」的记账应用，能保存流水。")).toBe("竹里小账");
  for (const request of ["把标题改成家庭账本", "只把主标题改成竹里小账，副标题和其他内容保持不变。", "Change the title to My Ledger"]) {
    expect(prompt(request)).toContain("Patch only the visible main heading");
    expect(prompt(request, false)).not.toContain("Patch only");
  }
  for (const request of ["把标题改成家庭账本并清空记录", "把标题改成家庭账本，增加导出", "把标题改成家庭账本\nApproval details", "Change the title to Home and edit the subtitle"]) {
    expect(prompt(request)).not.toContain("Patch only");
  }
});

it("only advances an implementation snapshot for the generated npm lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "checkpoint-"));
  const run = async (cmd: string) => ({ exitCode: 0, stdout: execFileSync("bash", ["-c", cmd], { cwd: dir, encoding: "utf8" }) });
  const snapshot = () => captureStudioWorkspaceSnapshot({ commands: { run } } as never, dir);
  try {
    writeFileSync(join(dir, "App.tsx"), "<h1>Test</h1>");
    const original = await snapshot();
    writeFileSync(join(dir, "package-lock.json"), "{}");
    const installed = await snapshot();
    expect(original.id).not.toBe(installed.id);
    expect(onlyInstallationLockChanged(original, installed)).toBe(true);
    expect(onlyInstallationLockChanged(installed, installed)).toBe(false);
    writeFileSync(join(dir, "App.tsx"), "<h1>Next</h1>");
    expect(onlyInstallationLockChanged(original, await snapshot())).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("checks a cold worker's installation before editing and compares again after editing", async () => {
  const runtime = new StudioPreviewRuntimeService({} as never);
  const session = { workDir: "/app" } as never;
  const run = vi.fn().mockResolvedValue({ stdout: "install:" + "a".repeat(64), exitCode: 0 });
  const box = { commands: { run } } as never;
  await runtime.inspectReconnectedDependencies(box, session);
  await runtime.syncDependenciesForManifestChange(box, session, vi.fn());
  expect(run.mock.calls[0][0]).toContain("STUDIO_CHECK_TREE=1 node");
  expect(run).toHaveBeenCalledTimes(2);
});
