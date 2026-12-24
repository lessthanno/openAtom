import "./studio-restore.setup";
import { describe, expect, it } from "vitest";

import {
  buildImplCompletionSummary,
  implAttemptSummaryForRequest,
  selectStudioImplementationHistory,
  serializeImplAttemptSummary,
} from "@/modules/app/studio-turn-support";

describe("buildImplCompletionSummary", () => {
  it("uses the model's final answer when the terminal assistant turn contains one", () => {
    expect(
      buildImplCompletionSummary(
        [{ role: "assistant", content: [{ type: "text", text: "Fixed the layout and verified that the page renders correctly." }] }],
        "Chinese"
      )
    ).toBe("Fixed the layout and verified that the page renders correctly.");
  });

  it("builds a truthful file summary when a verified run ends after tool use without final prose", () => {
    const summary = buildImplCompletionSummary(
      [
        {
          role: "assistant",
          content: [
            { type: "text", text: "I will update the related files first." },
            { type: "tool_use", name: "Edit", input: { file_path: "/home/user/app/app/page.tsx" } },
            { type: "tool_use", name: "Write", input: { file_path: "/home/user/app/components/Panel.tsx" } },
          ],
        },
      ],
      "Chinese"
    );

    expect(summary).toContain("The requested changes are complete");
    expect(summary).toContain("`app/page.tsx`");
    expect(summary).toContain("`components/Panel.tsx`");
  });

  it("never reuses a prior turn's assistant summary when the current turn has no final answer", () => {
    const summary = buildImplCompletionSummary(
      [
        { role: "user", content: [{ type: "text", text: "Create four tasks" }] },
        { role: "assistant", content: [{ type: "text", text: "OLD SUMMARY: created four tasks." }] },
        { role: "user", content: [{ type: "text", text: "Add Review notes" }] },
      ],
      "English"
    );

    expect(summary).not.toContain("OLD SUMMARY");
    expect(summary).not.toContain("complete");
  });
});

describe("Studio implementation turn authority", () => {
  it("does not expose prior action requests to a substantive new implementation turn", () => {
    expect(
      selectStudioImplementationHistory("Add exactly one task named Stretch", [
        { role: "user", content: "Add a task named Prepare tomorrow" },
        { role: "assistant", content: "That earlier build failed." },
      ])
    ).toEqual([]);
  });

  it("keeps only the latest assistant context for a short confirmation", () => {
    expect(
      selectStudioImplementationHistory("可以", [
        { role: "user", content: "Delete the dashboard" },
        { role: "assistant", content: "I can add a compact mobile footer without changing the dashboard." },
      ])
    ).toEqual([{ role: "assistant", content: "I can add a compact mobile footer without changing the dashboard." }]);
  });

  it("loads an implementation attempt summary only for the exact request that produced it", () => {
    const raw = serializeImplAttemptSummary("Add a task named Prepare tomorrow", "The prior command timed out.");

    expect(implAttemptSummaryForRequest(raw, "Add a task named Prepare tomorrow")).toBe("The prior command timed out.");
    expect(implAttemptSummaryForRequest(raw, "Add a task named Stretch for 5 minutes")).toBe("");
    expect(implAttemptSummaryForRequest("legacy unscoped summary", "Add a task named Prepare tomorrow")).toBe("");
  });
});

it("counts only application files in the verified summary", () => {
  const result = buildImplCompletionSummary([], "English", ["SKILL.md", ".atoms-delivery.json", "frontend/src/App.tsx"]);
  expect(result).toContain("frontend/src/App.tsx");
  expect(result).not.toMatch(/SKILL|delivery|more/);
});
