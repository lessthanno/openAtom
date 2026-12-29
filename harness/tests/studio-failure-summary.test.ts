import { describe, expect, it } from "vitest";

import {
  buildStudioFailureSummary,
  isStudioCompletionGateIssue,
  isStudioNoSourceChangeIssue,
  isStudioVerificationIssue,
  classifyStudioFailure,
} from "../src/studio/failure-summary";

describe("buildStudioFailureSummary", () => {
  it("distinguishes compiler diagnostics from failed interactions without echoing source", () => {
    const reason = "Render verification did not pass. TypeScript check failed: backend/src/routes.ts(11,3): error TS2339: private-field";
    const summary = buildStudioFailureSummary(reason);
    expect(summary).toContain("TypeScript check failed (TS2339)");
    expect(summary).toContain("backend");
    expect(summary).not.toMatch(/routes|private-field|interaction/);
    expect(isStudioVerificationIssue(summary)).toBe(true);
  });
  it("classifies an E2B interruption without exposing internal diagnostics", () => {
    const summary = buildStudioFailureSummary("E2B sandbox exited at internal-host with token=secret", "English");
    expect(summary).toContain("build environment stopped");
    expect(summary).not.toContain("internal-host");
    expect(summary).not.toContain("secret");
  });

  it("accepts web zh/en language tags", () => {
    expect(buildStudioFailureSummary("", "zh")).toMatch(/未收到具体原因/);
    expect(buildStudioFailureSummary("", "en")).toMatch(/detailed failure reason/);
  });

  it.each([
    ["Source snapshot restore failed", "未能恢复已保存的应用源码"],
    ["QUOTA_INSUFFICIENT", "额度不足"],
    ["TypeScript check failed: backend/src/routes.ts(11,3): error TS2339: private-field", "后端 TypeScript 检查未通过（TS2339）"],
    ["Scaffold marker on <html>", "app/layout.tsx"],
    ["Starter scaffold marker remains", "app/page.tsx"],
    ["expected text was not visible after interaction", "浏览器验证未通过"],
    ["STUDIO_SNAPSHOT_MISSING", "未能保存应用源码"],
    ["no current-turn source changes", "没有应用用户要求的源码修改"],
    ["MODEL_RUNTIME_INTERRUPTED", "编码环境"],
    ["render verification timed out", "未通过交互与页面渲染验证"],
    ["E2B sandbox exited at internal-host with token=secret", "构建环境"],
    ["MODEL_PROVIDER_UNAVAILABLE", "AI 服务"],
    ["socket timeout", "连接已超时"],
    ["unexpected diagnostic", "任务尚未完成"],
  ])("localizes public failure %s without leaking raw details", (error, expected) => {
    const summary = buildStudioFailureSummary(error, "Chinese");
    expect(summary).toContain(expected);
    expect(summary).toEqual(buildStudioFailureSummary(error, "zh"));
    expect(summary).not.toMatch(/secret|internal-host|private-field|routes\.ts|Retry|Studio preserved/);
    if (classifyStudioFailure(error).stage === "verification") expect(isStudioCompletionGateIssue(summary)).toBe(true);
  });

  it("reports verification before transport wording from a gate timeout", () => {
    const summary = buildStudioFailureSummary(
      "Render verification did not pass before the build deadline. Browser completion gate: locator.click timed out because reset was disabled.",
      "English"
    );
    expect(summary).toContain("interaction and render verification");
    expect(summary).not.toContain("execution connection");
  });

  it("does not misclassify a no-op implementation as a render failure", () => {
    const summary = buildStudioFailureSummary(
      "The implementation produced no current-turn source changes. Do not validate the previous app as this request's result.",
      "en"
    );
    expect(summary).toContain("did not apply the requested source change");
    expect(summary).not.toContain("interaction and render verification");
  });

  it("classifies a coding runtime interruption without inventing a source or render failure", () => {
    const summary = buildStudioFailureSummary("MODEL_RUNTIME_INTERRUPTED: coding runtime ended before the task finished", "English");
    expect(summary).toContain("coding runtime ended");
    expect(summary).not.toContain("did not apply the requested source change");
    expect(summary).not.toContain("interaction and render verification");
  });

  it("treats verification copy as a completion gate, not a transport interrupt", () => {
    expect(isStudioVerificationIssue("The generated app did not pass interaction and render verification, so this run was not marked complete.")).toBe(true);
    expect(isStudioCompletionGateIssue("This run did not apply the requested source change, so it was not marked complete.")).toBe(true);
    expect(isStudioNoSourceChangeIssue("This run did not apply the requested source change, so it was not marked complete.")).toBe(true);
    expect(isStudioCompletionGateIssue("Build interrupted")).toBe(false);
    expect(isStudioVerificationIssue("生成的应用未通过交互与页面渲染验证，因此本轮没有被标记为完成。")).toBe(true);
    expect(isStudioCompletionGateIssue("本轮实现没有应用用户要求的源码修改，因此没有被标记为完成。")).toBe(true);
    expect(isStudioNoSourceChangeIssue("本轮实现没有应用用户要求的源码修改，因此没有被标记为完成。")).toBe(true);
    expect(isStudioCompletionGateIssue("构建中断")).toBe(false);
  });

  it("classifies public failure codes without leaking provider or identity details", () => {
    expect(classifyStudioFailure("QUOTA_INSUFFICIENT")).toEqual({ code: "QUOTA_INSUFFICIENT", retryable: false, stage: "admission" });
    expect(classifyStudioFailure("E2B sandbox not found")).toEqual({
      code: "STUDIO_RUNTIME_INTERRUPTED",
      retryable: true,
      stage: "runtime-prepare",
    });
    expect(classifyStudioFailure("Studio completion verification failed.")).toEqual({
      code: "STUDIO_VERIFICATION_FAILED",
      retryable: true,
      stage: "verification",
    });
    expect(classifyStudioFailure("provider 503 at internal-host with token=secret")).toEqual({
      code: "MODEL_PROVIDER_UNAVAILABLE",
      retryable: true,
      stage: "planning",
    });
  });
});

it("distinguishes missing recovery source from a failed app interaction", () => {
  const cause = "Source snapshot restore failed: no snapshot or valid owner-bound checkpoint for ref. Refusing to continue from a blank template.";
  expect(classifyStudioFailure(cause).stage).toBe("source-restore");
  expect(isStudioVerificationIssue(cause)).toBe(false);
  expect(buildStudioFailureSummary(cause)).toContain("editing never started");
});
