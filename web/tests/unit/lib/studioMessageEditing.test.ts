import { describe, expect, it } from "vitest";

import { createStudioMessageEditBranch } from "@/lib/studioMessageEditing";
import type { ChatMessage } from "@/lib/types";

const history: ChatMessage[] = [
  { role: "user", content: "Build a portfolio" },
  { role: "assistant", content: "The first version is ready" },
  {
    role: "user",
    content: "Make it orange",
  },
  { role: "assistant", content: "Updated the colors" },
];

describe("createStudioMessageEditBranch", () => {
  it("keeps context before the edited turn and drops superseded messages", () => {
    expect(createStudioMessageEditBranch(history, 2, "  Make it blue  ")).toEqual({
      content: "Make it blue",
      contextHistory: history.slice(0, 2),
    });
  });

  it("rejects empty edits and non-user messages", () => {
    expect(createStudioMessageEditBranch(history, 2, "   ")).toBeNull();
    expect(createStudioMessageEditBranch(history, 1, "Replace assistant output")).toBeNull();
    expect(createStudioMessageEditBranch(history, 99, "Missing turn")).toBeNull();
  });
});
