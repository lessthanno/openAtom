// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { visibleCompletionSummary } from "@/lib/activity/narration";
import { ChatResult } from "@/components/chat/ChatResult";
import type { ChatMessage } from "@/lib/types";

const agent = { key: "impl", name: "Alex", role: "Engineer", initial: "A", color: "#222" };

it("leaves the conversation intact without version cards or archive actions", () => {
  const history: ChatMessage[] = [
    { role: "user", content: "First", turnId: "turn1" },
    { role: "assistant", content: "First reply", agent, turnId: "turn1", turnStatus: "completed" },
    { role: "user", content: "Next", turnId: "turn2" },
    { role: "assistant", content: "Second reply. Check it in Preview.", agent, turnId: "turn2", turnStatus: "completed" },
  ];
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<ChatResult history={history} loading={false} error={null} onOpenResult={() => {}} onEditUserMessage={() => {}} />);
  expect(host.textContent).toContain("First reply");
  expect(host.textContent).toContain("Second reply");
  expect(host.querySelectorAll(".oa-inline-preview")).toHaveLength(1);
  expect(host.querySelector(".x-assistant-row .x-msg-actions")).toBeNull();
  expect(host.querySelectorAll('.x-user-row [aria-label="Copy"]')).toHaveLength(2);
  expect(host.querySelectorAll('.x-user-row [aria-label="Edit message"]')).toHaveLength(2);
  expect(host.querySelector(".oa-chat-delivery, .oa-restored-event, .oa-undo")).toBeNull();
  expect(host.textContent).not.toMatch(/versions?|restore|share/i);
});

it("excludes internal artifacts from application edit counts and incomplete-build warnings", () => {
  const renderFiles = (paths: string[]) => renderToStaticMarkup(
    <ChatResult history={[
      { role: "user", content: "Build a log" },
      { role: "assistant", content: "", agent, files: paths.map(path => ({ path, action: "Edited" })) },
    ]} loading={false} error={null} />
  );
  const internal = renderFiles(["SKILL.md", "app/.atoms-delivery.json"]);
  expect(internal).not.toContain("Files changed");
  expect(internal).not.toContain("Edited ");
  const mixed = renderFiles(["SKILL.md", "app/frontend/src/App.tsx"]);
  expect(mixed).toContain("Edited 1 file");
  expect(mixed).toContain("App.tsx");
  expect(mixed).not.toContain("SKILL.md");
});

it("keeps normal prose intact while cleaning file lists from older generated summaries", () => {
  const title = "The requested changes are complete and the page passed render verification.";
  const list = "Updated `.atoms-delivery.json`, `SKILL.md`, `app/page.tsx` and 2 more.";
  expect(visibleCompletionSummary(list)).toBe(list);
  expect(visibleCompletionSummary(title + "\n\n" + list)).toBe("The requested changes are complete.\n\nUpdated `app/page.tsx`.");
});
