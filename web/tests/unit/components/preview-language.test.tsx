import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PreviewPane } from "@/components/chat/workspace/preview-pane";
import type { StudioController } from "@/components/chat/workspace/use-studio-controller";
import { localizeLegacyStudioProblemCopy } from "@/lib/studioLegacyChromeCopy";

const failure = {
  code: "PREVIEW_VERIFICATION_INCOMPLETE",
  title: "The app did not pass verification",
  message: "The preview may include unverified changes. Retry the build in chat.",
  diagnosticId: "diag-41",
  technicalDetails: "internal trace",
  action: "none",
};

function render(content: string, retained: boolean, problem = failure) {
  const studio = {
    activeTab: "preview",
    displayHistory: [{ role: "user", content }, { role: "assistant", content: "Verification failed." }],
    hasPreviewUrl: retained,
    hasDisplayedPreview: retained,
    iframeUrl: retained ? "about:blank" : "/",
    previewView: retained ? "ready" : "reconnect-failed",
    previewFiles: [],
    previewProblem: problem,
    lastPreviewBootPhase: { current: "Restoring files and dependencies…" },
  } as unknown as StudioController;
  return renderToStaticMarkup(<PreviewPane studio={studio} />);
}

describe("preview failures follow the user's language, including reopened sessions", () => {
  it("shows one localized warning above the retained frame and preserves the original failure for the next turn", () => {
    const zh = render("请用 Vue 3 创建一个游戏", true);
    expect(zh).toContain("应用检查未通过");
    expect(zh.match(/当前预览可能包含未经验证的更改/g)).toHaveLength(1);
    expect(zh).toContain("正在恢复文件和依赖");
    expect(zh).toContain("复制诊断信息");
    expect(zh).toContain("diag-41");
    expect(zh).toContain("<iframe");
    expect(zh).not.toMatch(/did not pass|unverified|internal trace|重试预览/);

    const en = render("Please adjust the game controls", true);
    expect(en).toContain(failure.title);
    expect(en.match(/unverified changes/g)).toHaveLength(1);
    expect(en).toContain("Copy diagnostics");
    expect(en).not.toMatch(/\p{Script=Han}|internal trace/u);
  });

  it.each([
    ["The app did not pass verification", "Retry the build in chat to get a verified preview.", "应用检查未通过", "通过验证的预览"],
    ["The build failed before the preview was ready", "Retry the build in chat.", "预览就绪前构建失败", "请在对话中重试构建"],
    ["Preview environment interrupted", "The preview was interrupted. Retry to reconnect. If a new environment is needed, saved code can be restored but local records are not included.", "预览环境中断", "本地记录"],
    ["Preview restore timed out", "Preview is taking too long. Retry to check the existing environment.", "预览恢复超时", "当前环境"],
    ["Stopped waiting for preview", "The server may still be restoring your project. Retry to check its status.", "已停止等待预览", "恢复项目"],
    ["Preview restore failed", "Reopen failed: preview runtime response was incomplete", "预览恢复失败", "返回的信息不完整"],
    ["Preview cannot be restored", "No saved source is available for this completed build. Rebuild from the saved conversation to create a recoverable source snapshot.", "预览无法恢复", "源码快照"],
    ["Preview connection ended", "You do not have access to this runtime session.", "预览连接已结束", "无权访问"],
  ])("localizes restored %s without changing recovery actions", (title, message, heading, detail) => {
    const problem = { ...failure, title, message, code: "PREVIEW_TEST", action: "retry-preview" };
    const zh = render("请继续", false, problem);
    expect(zh).toContain(heading);
    expect(zh).toContain(detail);
    expect(zh).toContain("重试预览");
    expect(zh).not.toContain("<iframe");
    expect(zh).not.toContain(message);
    const en = render("Please reply in English", false, localizeLegacyStudioProblemCopy(problem, "zh"));
    expect(en).toContain(title);
    expect(en).toContain(message);
    expect(en).toContain("Retry preview");
    expect(en).not.toMatch(/\p{Script=Han}/u);
  });
});
