// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { StudioActivityTimeline } from "@/components/chat/messages/activity-timeline";
import { projectStudioActivityTimeline, type StudioActivityEvent } from "@/lib/studioActivityTimeline";

it("groups public text with consecutive tools and verified milestones without exposing internal rows", () => {
  const events: StudioActivityEvent[] = [
    { id: "start", kind: "tool", name: "Read", state: "done" },
    { id: "phase:early", kind: "text", content: "Starting the service" },
    { id: "snapshot", kind: "text", content: "Working…" },
    { id: "hidden", kind: "text", content: "The user is asking about the request." },
    { id: "next", kind: "tool", name: "Search", state: "done" },
    { id: "check", kind: "progress", stage: "verification-needs-repair", progressId: "internal", state: "completed" },
    { id: "work", kind: "progress", stage: "repair-running", progressId: "fix", state: "completed" },
    { id: "copy", kind: "text", content: "Updating the search handler." },
    { id: "change", kind: "tool", name: "Edit", state: "done" },
    { id: "verified", kind: "progress", stage: "verification-passed", progressId: "verified", state: "completed" },
    { id: "save", kind: "progress", stage: "finalization-running", progressId: "save", state: "running" },
  ];
  const { groups, liveProgress } = projectStudioActivityTimeline(events);
  expect(groups.map(group => group.id)).toEqual(["start", "check", "work", "copy", "verified"]);
  expect(groups[0]?.tools.map(tool => tool.id)).toEqual(["start", "next"]);
  expect(groups[3]?.tools.map(tool => tool.id)).toEqual(["change"]);
  expect(liveProgress?.id).toBe("save");
});

it("shows one tool per group and preserves code targets and group disclosure across updates", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  const root = createRoot(element);
  const onOpenCode = vi.fn();
  const events: StudioActivityEvent[] = [
    { kind: "text", id: "title", content: "Checking this page." },
    { kind: "tool", id: "read", name: "Read", state: "done", meta: { path: "frontend/App.tsx" } },
    { kind: "tool", id: "grep", name: "Grep", state: "done", meta: { pattern: "heading" } },
    { kind: "tool", id: "run", name: "Bash", state: "error", meta: { summary: "npm test", output: "test details" } },
    { kind: "text", id: "fix", content: "Updating the heading." },
    { kind: "tool", id: "edit", name: "Edit", state: "done", meta: { path: "frontend/App.tsx" } },
  ];
  const render = () => act(() => root.render(<StudioActivityTimeline groups={projectStudioActivityTimeline(events).groups} onOpenCode={onOpenCode} />));
  try {
    render();
    const toggle = element.querySelector<HTMLButtonElement>(".x-studio-activity-group-toggle")!;
    const rows = () => element.querySelectorAll<HTMLButtonElement>("button.x-studio-activity-row");
    expect(rows()).toHaveLength(2);
    expect(toggle.textContent).toContain("Show 2 more");
    expect(toggle.querySelector("[aria-label='Contains failed actions']")).not.toBeNull();
    expect(toggle.parentElement).toBe(rows()[0]?.parentElement);
    act(() => toggle.click());
    events.push({ kind: "tool", id: "second", name: "Delete", state: "running", meta: { path: "frontend/Old.tsx" } });
    render();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(rows()).toHaveLength(4);
    expect(element.textContent).not.toMatch(/test details|Working/);
    act(() => rows().forEach(row => row.click()));
    expect(onOpenCode.mock.calls.map(([target]) => target.mode)).toEqual(["read", "search", "terminal", "diff"]);
    act(() => toggle.click());
    expect(rows()).toHaveLength(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
