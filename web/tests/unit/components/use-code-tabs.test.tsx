// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/types";
import { useCodeTabs } from "@/components/chat/workspace/use-code-tabs";

it.each([true, false])("updates only the original turn and tool, with mobile=%s", mobile => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: mobile }));
  const root = createRoot(document.createElement("div"));
  const view = { setActiveTab: vi.fn(), setH5Sheet: vi.fn(), setChatOpen: vi.fn(), setWorkspaceTabsReady: vi.fn() };
  let current!: ReturnType<typeof useCodeTabs>;
  function App({ history }: { history: ChatMessage[] }) {
    current = useCodeTabs({ ...view, displayHistory: history });
    return null;
  }
  function show(output: string) {
    const history: ChatMessage[] = [
      { role: "assistant", turnId: "one", content: "", activityEvents: [
        { kind: "tool", id: "event", toolCallId: "run", name: "Bash", state: "running", meta: { output } },
        { kind: "tool", id: "other", name: "Bash", state: "running", meta: { output: "unrelated" } },
      ], toolCalls: [{ id: "search", name: "Grep", state: "done", meta: { text: "hits" } }] },
      { role: "assistant", turnId: "two", content: "", toolCalls: [{ id: "run", name: "Bash", state: "done", meta: { output: "later" } }] },
    ];
    act(() => root.render(<App history={history} />));
  }
  try {
    show("first");
    const target = { mode: "terminal" as const, path: "", toolId: "run", turnId: "one", live: true };
    act(() => current.openCode(target));
    expect(view.setActiveTab).toHaveBeenCalledWith("code");
    expect(view.setH5Sheet).toHaveBeenCalledWith(null);
    if (mobile) expect(view.setChatOpen).toHaveBeenCalledWith(false);
    else expect(view.setChatOpen).not.toHaveBeenCalled();
    expect(current.codeTabs[0].output).toBe("first");
    act(() => current.openCode({ ...target, mode: "search", toolId: "search" }));
    act(() => current.openCode({ ...target, turnId: undefined, live: false, output: "archived" }));
    const activeKey = current.activeCodeKey;
    show("final");
    expect(current.codeTabs.map(tab => tab.output)).toEqual(["final", "hits", "archived"]);
    expect(current.activeCodeKey).toBe(activeKey);
    act(() => current.closeCodeTab(activeKey));
    expect(current.codeTabs).toHaveLength(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
