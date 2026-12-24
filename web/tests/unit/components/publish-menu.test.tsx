// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudioPreviewInterruption } from "@/components/chat/studio/StudioPreviewInterruption";
import { WebStudio } from "@/components/chat/WebStudio";
import type { PublishState } from "@/components/chat/PublishMenu";

const studio = vi.hoisted(() => ({
  activeTab: "preview", builtAgent: { name: "Demo" }, logLines: [] as string[], phase: "",
  runtimeSid: "", isRestoring: false, publishAgent: vi.fn(), publishState: { phase: "idle" } as PublishState,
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

it("keeps progress visible with technical logs collapsed until requested", () => {
  studio.phase = "Packaging the app…";
  studio.logLines = ["[deploy] compiling", "other activity"];
  const panel = open({ phase: "publishing" });
  expect(panel.querySelector("[aria-live]")?.textContent).toBe(studio.phase);
  const logs = panel.querySelector("details")!;
  expect(logs.open).toBe(false);
  expect(logs.querySelector("summary")?.textContent).toBe("Build logs");
  expect(logs.querySelector("pre")?.textContent).toBe("compiling");
  logs.open = true;
  studio.logLines.push("[deploy] ready");
  act(() => root.render(<WebStudio />));
  expect(logs.open).toBe(true);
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
