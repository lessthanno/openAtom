// @vitest-environment happy-dom
import EditorLayout from "@/app/studio/app/[id]/editor/layout";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudioPreviewInterruption } from "@/components/chat/studio/StudioPreviewInterruption";
import { WebStudio } from "@/components/chat/WebStudio";
import type { PublishState } from "@/components/chat/PublishMenu";

const studio = vi.hoisted(() => ({
  activeTab: "preview", builtAgent: { name: "Demo" }, logLines: [] as string[], phase: "",
  runtimeSid: "", isRestoring: false, publishAgent: vi.fn(), cancelDeploy: vi.fn(), publishState: { phase: "idle" } as PublishState,
}));
vi.mock("@/components/chat/workspace/use-studio-controller", () => ({ useStudioController: () => studio }));
vi.mock("@/components/chat/studio/StudioNavigation", () => ({ StudioNavigation: () => null }));
vi.mock("@/components/chat/workspace/conversation-pane", () => ({ ConversationPane: () => null }));
vi.mock("@/components/chat/workspace/preview-pane", () => ({ PreviewPane: () => null, PreviewTools: () => null }));
vi.mock("@/components/chat/workspace/code-workspace", () => ({ CodeWorkspace: () => null }));
vi.mock("@/components/chat/studio/ReportPanel", () => ({ ReportPanel: () => null }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  studio.runtimeSid = "runtime";
  studio.isRestoring = false;
  studio.publishAgent.mockClear();
  studio.cancelDeploy.mockClear();
  studio.logLines = [];
  studio.phase = "";
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function open(state: PublishState) {
  studio.publishState = state;
  act(() => root.render(<WebStudio />));
  act(() => host.querySelector<HTMLButtonElement>(".publish-trigger")!.click());
  return host.querySelector<HTMLElement>('[role="dialog"][aria-label="Publish app"]')!;
}

it.each([
  ["error", "Publish is not configured: missing FLY_API_TOKEN", true],
  ["blocked", "Publish is not configured: missing FLY_ORG_SLUG", false],
] as const)("shows one setup notice instead of a retry or runtime warning for %s", (phase, message, restoring) => {
  studio.isRestoring = restoring;
  studio.runtimeSid = "";
  const panel = open({ phase, message });
  expect(panel.children).toHaveLength(1);
  expect(panel.querySelector('[role="alert"]')?.textContent).toContain("Publishing isn’t set up");
  expect(panel.innerHTML).not.toMatch(/FLY_|Publish again|Restoring|Reconnect/);
  expect(panel.querySelector("button")).toBeNull();
});

it.each([true, false])("distinguishes active recovery from an absent runtime (restoring=%s)", restoring => {
  studio.runtimeSid = "";
  studio.isRestoring = restoring;
  const panel = open({ phase: "idle" });
  expect(panel.querySelector("small")?.textContent).toBe(restoring ? "Restoring the runtime. Please wait." : "Reconnect Preview before publishing.");
  expect(panel.querySelector("button")?.disabled).toBe(true);
});

it.each([
  [{ phase: "idle" }, "Start publish"],
  [{ phase: "error", message: "Network error" }, "Publish again"],
  [{ phase: "blocked", message: "Build check failed" }, "Publish again"],
] as const)("keeps a usable publish action for %j", (state, label) => {
  const panel = open(state);
  const action = panel.querySelector("button")!;
  expect(action.textContent).toBe(label);
  if ("message" in state) expect(panel.textContent).toContain(state.message);
  act(() => action.click());
  expect(studio.publishAgent).toHaveBeenCalledOnce();
});

it("opens logs by default and respects a manual collapse as new lines arrive", () => {
  studio.phase = "Packaging the app…";
  studio.logLines = ["[deploy] compiling", "other activity"];
  const panel = open({ phase: "publishing" });
  expect(panel.querySelector("[aria-live]")?.textContent).toBe(studio.phase);
  const logs = panel.querySelector("details")!;
  expect(logs.open).toBe(true);
  expect(logs.querySelector("summary")?.textContent).toBe("Build logs");
  expect(logs.querySelector("pre")?.textContent).toBe("compiling");
  logs.open = false;
  studio.logLines.push("[deploy] ready");
  act(() => root.render(<WebStudio />));
  expect(logs.open).toBe(false);
  expect(logs.querySelector("pre")?.textContent).toContain("ready");
});

it("reserves no preview space for publish progress but retains real diagnostics", () => {
  const retry = vi.fn();
  act(() => root.render(<StudioPreviewInterruption publishing onRetry={retry} />));
  expect(host.childNodes).toHaveLength(0);
  const problem = { title: "Preview failed", message: "Cannot connect", action: "retry-preview" as const };
  act(() => root.render(<StudioPreviewInterruption publishing problem={problem} onRetry={retry} />));
  expect(host.textContent).toContain("Preview failed");
  act(() => host.querySelector("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
});

it("keeps publishing on close, escape and the first click, and requires a fresh confirmation", () => {
  open({ phase: "checking" });
  const click = (name: string) => act(() => {
    Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!.click();
  });
  click("Close");
  expect(host.querySelector(".publish-panel")).toBeNull();
  click("Publishing…");
  click("Cancel publish");
  click("Keep publishing");
  click("Cancel publish");
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  click("Publishing…");
  expect(host.textContent).not.toContain("Confirm cancel");
  click("Cancel publish");
  expect(studio.cancelDeploy).not.toHaveBeenCalled();
  click("Confirm cancel");
  expect(studio.cancelDeploy).toHaveBeenCalledOnce();
});

it("preserves the open panel when the editor remounts, but not across projects", () => {
  studio.publishState = { phase: "idle" };
  const render = (project: string, page: string) => act(() =>
    root.render(<EditorLayout key={project}><WebStudio key={page} /></EditorLayout>));
  render("a", "initial");
  const toggle = () => act(() => host.querySelector<HTMLButtonElement>(".publish-trigger")!.click());
  toggle();
  render("a", "ready");
  expect(host.querySelector(".publish-panel")).not.toBeNull();
  toggle();
  expect(host.querySelector(".publish-panel")).toBeNull();
  toggle();
  render("b", "initial");
  expect(host.querySelector(".publish-panel")).toBeNull();
  expect(studio.publishAgent).not.toHaveBeenCalled();
});

it("ignores interrupted presses and inside clicks, and resets confirmation on outside click", () => {
  document.body.append(host);
  try {
    const panel = open({ phase: "published", url: "https://example.org" });
    act(() => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    expect(panel.isConnected).toBe(true);
    act(() => panel.querySelector<HTMLButtonElement>(".publish-link")!.click());
    expect(host.textContent).toContain("Confirm unpublish");
    act(() => document.body.click());
    expect(host.querySelector(".publish-panel")).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>(".publish-trigger")!.click());
    expect(host.textContent).not.toContain("Confirm unpublish");
  } finally {
    host.remove();
  }
});

it("keeps provider quota diagnostics out of restored messages", () => {
  const panel = open({ phase: "error", message: "Fly deploy failed: organization sample is limited to 3 machines. Request ID test" });
  expect(panel.textContent).toContain("Publishing capacity is full");
  expect(panel.textContent).not.toMatch(/sample|Request ID|Fly deploy/);
});

it("never renders raw fragments in expanded build logs", () => {
  studio.logLines = ["[deploy] compiling", "[deploy] organization sample", "[deploy] private-fragment"];
  const panel = open({ phase: "publishing" });
  expect(panel.querySelector("pre")?.textContent).toBe("compiling");
});
