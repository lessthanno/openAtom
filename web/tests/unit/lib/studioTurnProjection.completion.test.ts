import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildStudioFailureSummary } from "@atoms-demo/harness";
import { projectStudioFileDiff, projectStudioTerminalHistory, buildStudioFailureSummary as projectFailureSummary } from "@/lib/studioTurnProjection";
import type { ChatMessage } from "@/lib/types";

describe("StudioTurnProjection", () => {
  it("replaces guessed files with the authoritative task diff", () => {
    const message: ChatMessage = { role: "assistant", content: "", files: [{ action: "Edited", path: "guessed.tsx" }] };
    expect(projectStudioFileDiff(message, [{ action: "Edited", path: "app/page.tsx", additions: 12, deletions: 3 }]).files).toEqual([
      { action: "Edited", path: "app/page.tsx", additions: 12, deletions: 3 },
    ]);
  });

  it("seals the engineer bubble when the team leader also spoke in the same turn", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "做一个待办", turnId: "turn-plan" },
      {
        role: "assistant",
        content: "Plan confirmed.",
        turnId: "turn-plan",
        agent: { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#1C1917" },
      },
      {
        role: "assistant",
        content: "Starting implementation.",
        turnId: "turn-plan",
        agent: { key: "impl", name: "Alex", role: "Engineer", initial: "A", color: "#F59E0B" },
      },
    ];

    const next = projectStudioTerminalHistory(history, {
      turnId: "turn-plan",
      completion: { status: "completed", summary: "The todo app is ready to preview." },
    });

    expect(next[1]).toMatchObject({ agent: { key: "lead" }, content: "Plan confirmed." });
    expect(next[1]?.turnStatus).toBeUndefined();
    expect(next[2]).toMatchObject({ agent: { key: "impl" }, turnStatus: "completed", content: "The todo app is ready to preview." });
  });

  it("clears guessed files when the authoritative terminal diff is empty", () => {
    const history: ChatMessage[] = [
      { role: "user", content: "Change the title", turnId: "turn-empty" },
      { role: "assistant", content: "", turnId: "turn-empty", files: [{ action: "Edited", path: "guessed.tsx" }] },
    ];

    const next = projectStudioTerminalHistory(history, {
      turnId: "turn-empty",
      fileDiff: [],
      completion: { status: "failed", summary: "No source changes were preserved." },
    });

    expect(next[1]?.files).toEqual([]);
  });

  it("projects terminal failures through the shared harness summary", () => {
    const error = "MODEL_RUNTIME_INTERRUPTED: coding runtime ended before the task finished";
    expect(projectFailureSummary(error, "en")).toBe(buildStudioFailureSummary(error, "en"));
    expect(projectFailureSummary("The implementation produced no current-turn source changes.", "en")).toMatch(/did not apply the requested source change/);
  });

  it("does not import the Node harness barrel into the Studio client graph", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/studioTurnProjection.ts"), "utf8");
    expect(source).toContain('from "@atoms-demo/harness/studio/failure-summary"');
    expect(source).not.toMatch(/^import (?!type\b).*from ["']@atoms-demo\/harness["']/m);
  });
});
