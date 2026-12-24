// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { apiFetch } from "@/lib/apiUrl";
import { WebStudio } from "@/components/chat/WebStudio";

const view = vi.hoisted(() => ({ activeTab: "preview", chatOpen: true, setChatOpen: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/chat/workspace/code-workspace", () => ({ CodeWorkspace: () => null }));
vi.mock("@/components/chat/studio/ReportPanel", () => ({ ReportPanel: () => null }));
vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));
vi.mock("@/components/chat/workspace/use-studio-controller", () => ({
  useStudioController: () => ({
    sid: "0c62f8974b8f", ...view, publishState: { phase: "idle" }, workspaceTabsReady: true,
    builtAgent: { id: "runtime", name: "Chime Log" }, runtimeSid: "runtime", logLines: [],
  }),
}));
vi.mock("@/components/chat/workspace/preview-pane", () => ({
  PreviewPane: () => <div>Live preview<iframe title="App preview" /></div>, PreviewTools: () => null,
}));
vi.mock("@/components/chat/workspace/conversation-pane", () => ({ ConversationPane: () => <div className="x-msgs-scroll"><textarea /></div> }));
vi.mock("@/components/chat/studio/FilePreviewSheet", () => ({ FilePreviewSheet: () => null }));
vi.mock("@/components/chat/PublishMenu", () => ({ PublishMenu: () => <button>Publish</button> }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("mounts the live workspace without archive requests or mobile history controls", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WebStudio />));
    const tabs = host.querySelectorAll('[aria-label="Studio views"] button');
    expect(Array.from(tabs, tab => tab.textContent)).toEqual(["Chat", "Preview", "Report"]);
    expect(host.textContent).toContain("Chime Log");
    expect(host.textContent).toContain("Live preview");
    expect(host.textContent).toContain("Publish");
    expect(host.querySelector('[aria-label="Version history"], .oa-history, .oa-archive-bar')).toBeNull();
    expect(host.textContent).not.toMatch(/versions?|share/i);
    expect(apiFetch).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it("keeps the same conversation and fold state when switching workspace views", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WebStudio />));
    const chat = host.querySelector("textarea")!;
    chat.value = "unfinished";
    for (const chatOpen of [true, false]) {
      for (const activeTab of ["code", "report", "preview"]) {
        Object.assign(view, { chatOpen, activeTab });
        await act(async () => root.render(<WebStudio />));
        expect(host.querySelector("textarea")).toBe(chat);
        expect(chat.value).toBe("unfinished");
        expect(host.querySelector(".oa-header")?.getAttribute("data-split")).toBe(String(chatOpen));
        expect(host.querySelector(".oa-fold")).not.toBeNull();
        expect(Boolean(host.querySelector(".studio-pane-separator"))).toBe(chatOpen);
      }
    }
  } finally {
    Object.assign(view, { activeTab: "preview", chatOpen: true });
    act(() => root.unmount());
  }
});

it.each(["desktop", "mobile"])("keeps the draft, scroll and iframe when toggling %s navigation", async (layout) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const compact = layout === "mobile";
  const media = window.matchMedia("all");
  Object.defineProperty(media, "matches", { value: compact });
  vi.spyOn(window, "matchMedia").mockReturnValue(media);
  vi.mocked(apiFetch).mockImplementation(async () => Response.json({
    sessions: [
      { id: "0c62f8974b8f", title: "Chime Log", updatedAt: "2026-01-01" },
      { id: "001122334455", title: "Notes", updatedAt: "2026-01-02" },
      ...Array.from({ length: 8 }, (_, i) => ({ id: String(i), title: "Example " + i, updatedAt: "2026-01-02" })),
    ],
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WebStudio />));
    const studio = host.querySelector(".oa-studio")!;
    const open = host.querySelector<HTMLButtonElement>('[aria-label="Open navigation"]')!;
    const draft = host.querySelector("textarea")!;
    const frame = host.querySelector("iframe")!;
    const scroll = host.querySelector<HTMLElement>(".x-msgs-scroll")!;
    draft.value = "unfinished";
    scroll.scrollTop = 128;
    await act(async () => open.click());
    expect(studio.getAttribute("data-navigation-open")).toBe("true");
    const overlay = document.querySelector<HTMLDialogElement>('dialog[aria-label="Project navigation"]');
    expect(Boolean(overlay?.open)).toBe(compact);
    expect(Boolean(host.querySelector(".oa-navigation-rail"))).toBe(!compact);
    expect(host.textContent).not.toContain("New project");
    const current = document.querySelector<HTMLButtonElement>('.fh-recent button[aria-current="page"]')!;
    expect(document.querySelectorAll(".fh-recent button")).toHaveLength(8);
    expect(current.textContent).toBe("Chime Log");
    await act(async () => (overlay ?? current).click());
    expect(studio.getAttribute("data-navigation-open")).toBe("false");
    expect(push).not.toHaveBeenCalled();
    expect(view.setChatOpen).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")).toBe(draft);
    expect(draft.value).toBe("unfinished");
    expect(host.querySelector("iframe")).toBe(frame);
    expect(host.querySelector(".x-msgs-scroll")?.scrollTop).toBe(128);
    await act(async () => open.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.fh-recent button[title="Notes"]')!.click());
    expect(push).toHaveBeenCalledWith("/studio/app/001122334455/editor");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
