// @vitest-environment happy-dom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuestionCard, type QuestionCardQuestion } from "@/components/ui/QuestionCard";
import { themeForOption } from "@/components/ui/ThemeChoices";
import { followStudioConversation } from "@/lib/studioConversationScroll";
import { PlanDraftCard } from "@/components/chat/PlanDraftCard";
import { AssistantMsg } from "@/components/chat/messages/assistant-message";

const agent = { key: "lead", name: "Mike", color: "#444", initial: "M" };
const questions: QuestionCardQuestion[] = [
  { id: "scope", type: "choice", q: "Which pages?", options: ["One page — Only the essentials", "All pages"] },
  { id: "style", type: "text", q: "Preferred style?" },
  { id: "audience", type: "text", q: "Who is this for?" },
];
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  React.act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = (view: React.ReactElement) => React.act(() => root.render(view));
const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label);
const click = (label: string) => React.act(() => button(label)!.click());
const type = (text: string) => React.act(() => {
  const field = host.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});

it("keeps original strings, preserves drafts between steps, and submits only on the last question", () => {
  const submit = vi.fn();
  render(<QuestionCard agent={agent} questions={questions} onSubmit={submit} />);
  expect(host.querySelectorAll("legend")).toHaveLength(1);
  expect(button("Back")).toBeUndefined();
  expect(button("Next")?.disabled).toBe(true);
  React.act(() => host.querySelector("input")!.click());
  click("Next");
  expect(host.querySelectorAll("input")).toHaveLength(4);
  expect(host.querySelector("input")!.checked).toBe(true);
  click("Next themes");
  React.act(() => host.querySelector("input")!.click());
  click("Next");
  type("New users");
  click("Back");
  expect(host.querySelector("input")!.checked).toBe(true);
  click("Next");
  expect(host.querySelector("textarea")!.value).toBe("New users");
  expect(submit).not.toHaveBeenCalled();
  click("Submit");
  expect(submit).toHaveBeenCalledWith({ scope: "One page — Only the essentials", style: "Midnight", audience: "New users" });
});

it("collapses accepted questions independently of the plan and lets the reader page through answers", () => {
  const answers = { scope: "All pages", style: "Custom theme", audience: "History" };
  render(<QuestionCard agent={agent} questions={questions} />);
  render(<><QuestionCard agent={agent} questions={questions} submittedAnswers={answers} /><PlanDraftCard summary="First draft" status="awaiting_approval" /></>);
  expect(button("Questions")?.getAttribute("aria-expanded")).toBe("false");
  expect(button("Plan")?.getAttribute("aria-expanded")).toBe("true");
  expect(button("Questions")?.textContent).toContain("Answered");
  expect(button("Questions")?.textContent).not.toContain("1 / 3");
  click("Questions");
  expect(button("Questions")?.textContent).toContain("1 / 3");
  expect(host.querySelector("input:checked")?.hasAttribute("disabled")).toBe(true);
  click("Next");
  expect(host.textContent).toContain("Custom theme");
  click("Next");
  expect(host.textContent).toContain("History");
  expect(button("Submit")).toBeUndefined();
  click("Back");
  expect(button("Plan")?.getAttribute("aria-expanded")).toBe("true");
});

it("keeps revisions, approval, and read-only plan history distinct", () => {
  const approve = vi.fn();
  const revise = vi.fn();
  const props = { summary: "A plan", onApprove: approve, onRevise: revise };
  render(<PlanDraftCard {...props} status="awaiting_approval" />);
  click("Revise plan");
  expect(button("Submit revision")?.disabled).toBe(true);
  type("  Add search  ");
  click("Submit revision");
  expect(revise).toHaveBeenCalledWith("Add search");
  click("Cancel");
  click("Approve and start");
  expect(approve).toHaveBeenCalledTimes(1);
  render(<PlanDraftCard {...props} status="approved" />);
  expect(button("Plan")?.getAttribute("aria-expanded")).toBe("false");
  click("Plan");
  expect(host.textContent).toContain("A plan");
  expect(button("Approve and start")).toBeUndefined();
});

it("keeps the entire plan keyboard-readable and approval outside its scroll area", () => {
  host.style.width = "320px";
  const submit = vi.fn();
  const path = "very-long-name-".repeat(18);
  const summary = [
    "### Scope", "- **Home** and search", "- 保存草稿并支持全文检索。", "",
    "Keep line one.\nKeep line two.", "", path, "", "![Chart](https://example.test/preview.png)", "",
    "最后一步保留现有数据。",
  ].join("\n");
  render(<AssistantMsg agent={{ ...agent, role: "Lead" }} content="" isLast loading={false}
    planDraft={{ summary, status: "awaiting_approval", requestId: "draft-42" }} onSubmitAnswers={submit} />);
  const details = host.querySelector<HTMLElement>('[aria-label="Plan details"]')!;
  details.focus();
  expect(document.activeElement).toBe(details);
  expect(details.querySelector("h3")?.textContent).toBe("Scope");
  expect(details.querySelectorAll("li")).toHaveLength(2);
  expect(details.querySelector("strong")?.textContent).toBe("Home");
  expect(details.textContent).toContain("Keep line one.\nKeep line two.");
  expect(details.textContent).toContain(path);
  expect(details.querySelector("img")).toBeNull();
  expect(details.textContent).toContain("最后一步保留现有数据。");
  expect(details.contains(button("Approve and start")!)).toBe(false);
  expect(button("Approve and start")?.parentElement).toBe(button("Revise plan")?.parentElement);
  click("Approve and start");
  expect(submit).toHaveBeenCalledWith("lead", { __plan_action: "approve" }, "draft-42");
});

it.each(["Store notes locally. Keep all prior entries. ", "将笔记保存在本地。保留所有已有的记录。"])(
  "separates long plain prose without dropping any text for %s",
  (prose) => {
    const summary = prose.repeat(8).trim();
    render(<PlanDraftCard summary={summary} status="approved" />);
    click("Plan");
    const details = host.querySelector('[aria-label="Plan details"]')!;
    expect(details.querySelectorAll("p").length).toBeGreaterThan(1);
    expect(details.textContent).toBe(summary);
  }
);

it("anchors the next question above the grid, including after a queued tail follow", () => {
  host.className = "x-msgs-scroll";
  Object.defineProperties(host, {
    clientWidth: { value: 320 },
    clientHeight: { value: 338 },
    scrollHeight: { value: 1510 },
  });
  host.scrollTop = 630;
  render(<QuestionCard agent={agent} questions={questions} onSkip={() => {}} />);
  const card = host.querySelector("section")!;
  card.getBoundingClientRect = () => ({ top: 600 - host.scrollTop } as DOMRect);
  React.act(() => host.querySelector("input")!.click());
  click("Next");
  expect(host.scrollTop).toBe(556);
  followStudioConversation(host);
  expect(host.scrollTop).toBe(556);
  expect(button("Questions")?.textContent).toContain("2 / 3");
  expect(button("Skip")?.disabled).toBe(false);
  expect(host.querySelector("legend")?.textContent).toContain("Design style");
  const pager = button("Next themes")!;
  expect(Boolean(pager.compareDocumentPosition(host.querySelector("label")!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  click("Questions");
  followStudioConversation(host);
  expect(host.scrollTop).toBe(1510);
});

it("uses the option palette for both thumbnail and swatches while submitting the complete answer", () => {
  const options = [
    "Foundry Ink — off-white paper and dark charcoal",
    "Midnight Toll — amber glow",
    "Pearl Mist — silver",
  ];
  const submit = vi.fn();
  render(<QuestionCard agent={agent} questions={[{ ...questions[1], type: "choice", options }]} onSubmit={submit} />);
  const labels = host.querySelectorAll("label");
  expect(labels[1].textContent).toBe("Foundry Ink");
  expect(labels[2].textContent).toBe("Midnight Toll");
  expect(labels[3].textContent).toBe("Pearl Mist");
  expect(labels[1].querySelector("rect")?.getAttribute("fill")).toBe("#F7F5ED");
  expect(labels[1].querySelector("path[fill-rule]")?.getAttribute("fill")).toBe("#232422");
  expect(labels[2].querySelector("circle")?.getAttribute("fill")).toBe("#FFB347");
  expect(labels[3].querySelector("circle")?.getAttribute("fill")).toBe("#A9B0BA");
  expect(labels[2].querySelectorAll("span[aria-hidden] > span")).toHaveLength(4);
  React.act(() => labels[2].querySelector("input")!.click());
  click("Submit");
  expect(submit).toHaveBeenCalledWith({ style: options[1] });
});

it("prefers explicit colors and uses neutral swatches for unknown themes", () => {
  expect(themeForOption("Untitled — #FAFAF9 #282829 #F4B710").palette[2]).toBe("#F4B710");
  expect(themeForOption("Inkdrop — matte silver").palette[2]).toBe("#A9B0BA");
  expect(themeForOption("Untitled").palette.join(" ")).toBe("#F5F5F5 #353535 #767676 #DDDDDD");
});

it("renders the described canvas and accent together and submits the original option", () => {
  const options = [
    "Carbon Studio: charcoal black & electric cyan",
    "Midnight Forge: deep navy & molten orange",
    "Parchment Press: warm ivory & burnt sienna",
  ];
  const expected = [["#191B1E", "#00E5FF"], ["#0C1933", "#FF7629"], ["#FFF7E5", "#B65332"]];
  const submit = vi.fn();
  render(<QuestionCard agent={agent} questions={[{ ...questions[1], type: "choice", options }]} onSubmit={submit} />);
  const cards = Array.from(host.querySelectorAll("label")).slice(1);
  expect(cards).toHaveLength(3);
  cards.forEach((card, i) => {
    const [canvas, accent] = expected[i];
    expect(card.querySelector("rect")?.getAttribute("fill")).toBe(canvas);
    expect(card.querySelector("circle")?.getAttribute("fill")).toBe(accent);
    const dots = card.querySelectorAll<HTMLElement>("span[aria-hidden] > span");
    expect(dots[0].style.backgroundColor.toUpperCase()).toBe(canvas);
    expect(dots[2].style.backgroundColor.toUpperCase()).toBe(accent);
  });
  React.act(() => cards[0].querySelector("input")!.click());
  click("Submit");
  expect(submit).toHaveBeenCalledWith({ style: options[0] });
});

it("uses the description even for a known name and respects explicit color values", () => {
  expect(themeForOption("Warm — electric cyan on deep navy").palette).toEqual(["#0C1933", "#F3F7FF", "#00E5FF", "#30486F"]);
  expect(themeForOption("工业风：炭黑底，亮青色点缀").palette[2]).toBe("#00E5FF");
  expect(themeForOption("Night: navy &amp; orange #012 #eee #f80").palette.slice(0, 3)).toEqual(["#012", "#eee", "#f80"]);
  expect(themeForOption("Ink — off-white paper with dark charcoal type").palette[0]).toBe("#F7F5ED");
});

it("anchors an answered question and returns to the tail on collapse when opened there", () => {
  host.className = "x-msgs-scroll";
  Object.defineProperties(host, {
    clientHeight: { value: 500 },
    scrollHeight: { get: () => host.querySelector('[aria-expanded="true"]') ? 1400 : 1000 },
  });
  host.scrollTop = 489.5;
  render(<QuestionCard agent={agent} questions={questions} submittedAnswers={{ scope: "All pages" }} />);
  const card = host.querySelector("section")!;
  card.getBoundingClientRect = () => ({ top: 710 - host.scrollTop } as DOMRect);
  const toggle = host.querySelector<HTMLButtonElement>("[data-history-question]")!;
  React.act(() => toggle.click());
  expect(host.scrollTop).toBe(666);
  React.act(() => toggle.click());
  expect(host.scrollTop).toBe(1000);
  host.scrollTop = 500;
  React.act(() => toggle.click());
  host.scrollTop = 390;
  React.act(() => toggle.click());
  expect(host.scrollTop).toBe(390);
});


it("keeps an interrupted plan readable without a live response handler", () => {
  render(<AssistantMsg agent={{ ...agent, role: "Lead" }} content="" isLast loading={false}
    planDraft={{ summary: "Saved plan", status: "awaiting_approval", requestId: "ended" }} />);
  click("Plan");
  expect(host.textContent).toContain("Saved plan");
  expect(button("Approve and start")).toBeUndefined();
  expect(button("Revise plan")).toBeUndefined();
});

it("uses the requested controls when a layout prompt also mentions style", () => {
  const submit = vi.fn();
  render(<QuestionCard agent={agent} questions={[
    { id: "layout", q: "Which layout style?", type: "choice", options: ["List", "Grid"] },
    { id: "subtitle", q: "Subtitle for this visual style?", type: "text" },
  ]} onSubmit={submit} />);
  expect(host.querySelector("legend")?.textContent).toContain("Single choice");
  React.act(() => host.querySelector("input")!.click());
  click("Next");
  expect(host.querySelector("legend")?.textContent).toContain("Free text");
  type("Sample line");
  click("Submit");
  expect(submit.mock.calls[0]?.[0]).toMatchObject({ layout: "List", subtitle: "Sample line" });
});
