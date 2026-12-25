// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatResult } from "@/components/chat/ChatResult";
import { AssistantMsg } from "@/components/chat/messages/assistant-message";
import { StudioSuggestions } from "@/components/chat/studio/StudioConversationTools";

import { StudioLiveTail } from "@/components/chat/messages/run-activity";

type Message = ComponentProps<typeof AssistantMsg>;
const agent = { key: "impl", name: "Alex", role: "Engineer", initial: "A", color: "#222", mission: "Internal build instructions" };
const path = "frontend/src/components/collection/[id]/SeedEditor.tsx";
const activityEvents: Message["activityEvents"] = [
  { kind: "text", id: "narration", content: "Checking the seed editor." },
  { kind: "tool", id: "read", name: "Read", state: "done", meta: { path, summary: "frontend/..." } },
  { kind: "tool", id: "search", name: "Search", state: "done", meta: { summary: "backend/src" } },
];
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function render(props: Partial<Message>) {
  act(() => root.render(<AssistantMsg agent={agent} content="" isLast loading={false} {...props} />));
}

describe("assistant activity", () => {
  it("keeps a single live clock across long checks, repairs and reconnect, and stops for review and terminal states", () => {
    vi.useFakeTimers();
    const startedAt = Date.now() - 601_000;
    type Tail = ComponentProps<typeof StudioLiveTail>;
    const update = (message: Partial<NonNullable<Tail["message"]>>, props: Partial<Tail> = {}) =>
      act(() => root.render(<StudioLiveTail startedAt={startedAt} message={{role:"assistant",content:"",...message}} {...props} />));
    const check = {kind:"progress",id:"p1",progressId:"p1",stage:"verification-running",state:"running"} as const;
    const fix = {...check, id:"p2",progressId:"p2",stage:"repair-running"} as const;
    update({activityEvents:[check]});
    expect(element.textContent).toContain("Checking the app…10m 1s");
    act(() => {vi.advanceTimersByTime(1000);});
    update({activityEvents:[fix]});
    expect(element.textContent).toContain("Fixing issues found during checks…10m 2s");
    update({activityEvents:[fix,check]});
    expect(element.textContent).toContain("Rechecking");
    update({activityEvents:[check]}, {phase:"Reconnecting to build…"});
    expect(element.textContent).toBe("Reconnecting…10m 2s");
    update({questions:[{id:"q",q:"Name?",type:"text"}]});
    expect(element.textContent).toBe("");
    update({planDraft:{summary:"Build",status:"awaiting_approval"}});
    expect(element.textContent).toBe("");
    update({}, {stopping:true});
    expect(element.textContent).toContain("Stopping…");
    for (const turnStatus of ["cancelled","failed","completed"] as const) {
      update({turnStatus});
      expect(element.textContent).toBe("");
    }
  });

  it("does not leave a product avatar for an empty handoff", () => {
    render({ agent: { ...agent, key: "studio-system", name: "openAtom" } });
    expect(element.querySelector(".oa-identity")).toBeNull();
    render({ agent: { ...agent, key: "studio-system", name: "openAtom" }, content: "Ready." });
    expect(element.querySelector(".oa-identity")).not.toBeNull();
  });

  it("keeps the clock outside the disclosure and closes the actual steps on completion", () => {
    vi.useFakeTimers();
    const turnStartedAt = Date.now() - 11_000;
    const onOpenCode = vi.fn();
    const props = { activityEvents, turnStartedAt, onOpenCode };
    render({ ...props, loading: true });
    expect(element.textContent).not.toContain(agent.mission);
    expect(element.textContent).toContain("Alex|Engineer");
    expect(element.textContent).not.toContain("Working");
    const summary = () => element.querySelector<HTMLButtonElement>(".x-studio-run-summary")!;
    expect(summary().textContent).not.toContain("11s");
    expect(summary().getAttribute("aria-expanded")).toBe("true");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(summary().textContent).not.toContain("12s");
    const detail = element.querySelector<HTMLSpanElement>(".x-studio-activity-detail")!;
    expect(detail.title).toBe(path);
    act(() => detail.closest("button")!.click());
    expect(onOpenCode).toHaveBeenCalledWith(expect.objectContaining({ mode: "read", path, toolId: "read", live: true }));
    const group = element.querySelector<HTMLButtonElement>(".x-studio-activity-group-toggle")!;

    expect(group.textContent).toContain("Show 1 more");
    expect(element.textContent).not.toContain("backend/src");
    act(() => group.click());
    expect(element.textContent).toContain("backend/src");
    render({ ...props, turnStatus: "completed", content: "All set.", contentFinalized: true });
    expect(summary().getAttribute("aria-expanded")).toBe("false");
    expect(summary().textContent).toContain("Processed 1 step");
    expect(element.textContent).toContain("All set.");
    act(() => summary().click());
    expect(element.textContent).toContain("SeedEditor.tsx");
  });

  it("opens tools and file changes in the original turn without inline output", () => {
    const onOpenCode = vi.fn();
    const history: ComponentProps<typeof ChatResult>["history"] = [
      { role: "user", content: "First change" },
      {
        role: "assistant", content: "Updated.", turnId: "first", turnStatus: "completed",
        files: [{ path, action: "edit", additions: 5, deletions: 2 }],
        activityEvents: [
          { kind: "tool", id: "edit", toolCallId: "call-1", name: "Edit", state: "done", meta: { path: "/home/user/app/" + path } },
          { kind: "tool", id: "grep", name: "Grep", state: "done", meta: { pattern: "Editor", text: "src/Editor.tsx:42:hit" } },
          { kind: "tool", id: "bash", name: "Bash", state: "done", meta: { summary: "npm test", output: "test report" } },
        ],
      },
      { role: "user", content: "Next change" },
      { role: "assistant", content: "", turnId: "second", activityEvents: [
        { kind: "tool", id: "build", name: "Bash", state: "running", meta: { command: "npm run build", output: "in progress" } },
      ] },
    ];
    act(() => root.render(<ChatResult history={history} loading error={null} onOpenCode={onOpenCode} />));
    act(() => element.querySelector<HTMLButtonElement>(".x-studio-run-summary")!.click());
    act(() => element.querySelector<HTMLButtonElement>(".x-studio-activity-group-toggle")?.click());
    const rows = element.querySelectorAll<HTMLButtonElement>("button.x-studio-activity-row");
    expect(rows).toHaveLength(4);
    act(() => rows.forEach(row => row.click()));
    act(() => element.querySelector<HTMLButtonElement>(".x-edited-files-row")!.click());
    const change = { turnId: "first", mode: "diff", path, additions: 5, deletions: 2, live: false };
    expect(onOpenCode.mock.calls.map(([target]) => target)).toEqual([
      { ...change, toolId: "call-1" },
      { turnId: "first", mode: "search", toolId: "grep", command: "Editor", output: "src/Editor.tsx:42:hit", path: "", live: false },
      { turnId: "first", mode: "terminal", toolId: "bash", command: "npm test", output: "test report", path: "", live: false },
      { turnId: "second", mode: "terminal", toolId: "build", command: "npm run build", output: "in progress", path: "", live: true },
      change,
    ]);
    expect(element.textContent).not.toMatch(/test report|in progress|42:hit/);
    expect(element.querySelector(".x-studio-tool-output")).toBeNull();
  });

  it("never marks historical files without a turn id as live", () => {
    const onOpenCode = vi.fn();
    render({ onOpenCode, isLast: false, loading: true, toolCalls: [
      { name: "Read", state: "done", meta: { path: "./src/page.tsx:7" } },
      { name: "Read", state: "done", meta: { path: "../outside" } },
    ] });
    act(() => element.querySelector<HTMLButtonElement>(".x-studio-run-summary")!.click());
    const rows = element.querySelectorAll<HTMLButtonElement>("button.x-studio-activity-row");
    expect(rows).toHaveLength(1);
    act(() => rows[0].click());
    expect(onOpenCode).toHaveBeenCalledWith(expect.objectContaining({
      mode: "read", path: "src/page.tsx", line: 7, turnId: undefined, live: false,
    }));
  });

  it("keeps preview in the reply text without an assistant action row", () => {
    const onOpenResult = vi.fn();
    render({ content: "All set.", turnStatus: "completed", contentFinalized: true, onOpenResult });
    expect(element.querySelector('.x-msg-actions, [aria-label="Preview"], [aria-label="Copy"], [aria-label="Helpful"], [aria-label="Not helpful"]')).toBeNull();
    render({ content: "Click Preview to see the result.", turnStatus: "completed", contentFinalized: true, onOpenResult });
    const inline = element.querySelector<HTMLButtonElement>("button.oa-inline-preview")!;
    expect(inline.textContent).toBe("Preview");
    inline.click();
    expect(onOpenResult).toHaveBeenCalledTimes(1);
    expect(element.textContent).not.toMatch(/versions?|restore|share/i);
  });

  it("still inserts suggested edits independently of assistant feedback", () => {
    const onInsert = vi.fn();
    act(() => root.render(<StudioSuggestions project="Field Log" onInsert={onInsert} />));
    const suggestion = element.querySelector<HTMLButtonElement>('[aria-label="Suggested edits"] button')!;
    suggestion.click();
    expect(onInsert).toHaveBeenCalledWith(expect.stringContaining("Field Log"));
  });

  it("keeps only real historical questions with the later plan", () => {
    render({
      isLast: false,
      planDraft: { summary: "Build the catalog.", status: "approved" },
      questions: [{ id: "__plan__", q: "Placeholder question", type: "text" }, { id: "name", q: "Name?", type: "text" }],
      answers: { name: "Seed Shelf" },
    });
    expect(element.textContent).toContain("Seed Shelf");
    expect(element.textContent).not.toContain("Placeholder question");
    expect(element.querySelector("textarea, input")).toBeNull();
  });
});
