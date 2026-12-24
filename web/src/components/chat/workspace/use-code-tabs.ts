import { useMemo, useState } from "react";
import { activate, tabKey, type CodeTarget } from "./code-target";
import { isMobileStudioViewport } from "./studio-runtime";
import type { ChatMessage } from "@/lib/types";
import type { useWorkspaceState } from "./use-workspace-state";

type CodeView = Pick<ReturnType<typeof useWorkspaceState>, "setWorkspaceTabsReady" | "setActiveTab" | "setH5Sheet"> & {
  setChatOpen: (open: boolean) => void;
  displayHistory: ChatMessage[];
};

// The build stream replaces bounded output snapshots. Match the exact turn
// and tool rather than appending chunks or inspecting the latest command.
function withCurrentOutput(tab: CodeTarget, history: ChatMessage[]): CodeTarget {
  if (!tab.live || !tab.turnId || !tab.toolId || (tab.mode !== "terminal" && tab.mode !== "search")) return tab;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (message.role !== "assistant" || message.turnId !== tab.turnId) continue;
    const event = message.activityEvents?.find(item => item.kind === "tool" && (item.toolCallId || item.id) === tab.toolId);
    const meta = event?.kind === "tool" ? event.meta : message.toolCalls?.find(call => call.id === tab.toolId)?.meta;
    const output = [meta?.output, meta?.text].find((value): value is string => typeof value === "string" && Boolean(value));
    if (output) return output === tab.output ? tab : { ...tab, output };
  }
  return tab;
}

export function useCodeTabs(view: CodeView) {
  const [state, set] = useState<{ tabs: CodeTarget[]; active: string }>({ tabs: [], active: "" });
  const { displayHistory } = view;
  const codeTabs = useMemo(() => state.tabs.map(tab => withCurrentOutput(tab, displayHistory)), [state.tabs, displayHistory]);
  function openCode(target: CodeTarget) {
    set(current => ({ tabs: activate(current.tabs, target), active: tabKey(target) }));
    view.setWorkspaceTabsReady(true);
    if (isMobileStudioViewport()) view.setChatOpen(false);
    view.setH5Sheet(null);
    view.setActiveTab("code");
  }
  function closeCodeTab(key: string) {
    set(current => {
      const idx = current.tabs.findIndex(tab => tabKey(tab) === key);
      const tabs = current.tabs.filter(tab => tabKey(tab) !== key);
      const next = tabs[Math.min(idx, tabs.length - 1)];
      return { tabs, active: current.active === key ? (next ? tabKey(next) : "") : current.active };
    });
  }
  return { codeTabs, activeCodeKey: state.active, openCode, closeCodeTab };
}
