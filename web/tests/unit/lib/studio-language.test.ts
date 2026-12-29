import { describe, expect, it } from "vitest";
import { resolveStudioUiLanguage } from "@/lib/activity/narration";
import { normalizeChatMessage } from "@/lib/normalizeChatMessage";
import { localizeLegacyStudioChromeCopy } from "@/lib/studioLegacyChromeCopy";

describe("turn language on resume", () => {
  const history = [{ role: "user", content: "请继续" }, { role: "assistant", content: "Updated" }];
  it("ignores neutral input, quoted labels and assistant text", () => {
    expect(resolveStudioUiLanguage("OK", history)).toBe("zh");
    expect(resolveStudioUiLanguage("Change title to “任务”", history)).toBe("en");
    expect(resolveStudioUiLanguage("用英文回复，网站保留中文", history)).toBe("en");
    expect(resolveStudioUiLanguage("用 Vue 3 改成英文网站", history)).toBe("zh");
  });
  it("preserves a saved system message until its own turn is rendered", () => {
    const content = "本轮执行已停止。完整执行记录和已保存的工作均已保留。";
    expect(normalizeChatMessage({ role: "assistant", content })?.content).toBe(content);
    expect(localizeLegacyStudioChromeCopy("Answer not confirmed", "zh")).toBe("回答尚未确认");
    expect(localizeLegacyStudioChromeCopy("const label = 'Save'", "zh")).toBe("const label = 'Save'");
  });
});
