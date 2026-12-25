import { describe, expect, it } from "vitest";
import { projectStudioTextChunk, projectStudioTaskProgress, projectStudioToolCall, projectStudioTurnCompletion } from "@/lib/studioTurnProjection";
import { projectStudioActivityTimeline, completeStudioActivity } from "@/lib/studioActivityTimeline";
import type { ChatMessage } from "@/lib/types";

describe("StudioTurnProjection", () => {
  it.each([false, true])("separates compiler progress from general success claims, replay=%s", isReplay => {
    const compiler = "TypeScript check passes clean.";
    for (const [input, expected] of [
      [compiler + " All systems are good.", compiler],
      ["**All systems are good.**", ""],
      ["All systems are good except uploads.", "All systems are good except uploads."],
      ["I am checking whether all systems are good.", "I am checking whether all systems are good."],
    ] as const) {
      for (let cut = 1; cut < input.length; cut++) {
        let message: ChatMessage = { role: "assistant", content: "" };
        [input.slice(0, cut), input.slice(cut)].forEach((content, index) => {
          message = projectStudioTextChunk(message, { activityId: "text:event-" + (index + 1), content, isReplay });
        });
        const items = projectStudioActivityTimeline(message.activityEvents ?? []).groups;
        expect(items.map(group => group.narration?.content).join(" ").replace(/\s+/g, " ")).toBe(expected);
      }
    }
    expect(completeStudioActivity([], compiler + " All systems are good.").finalContent).toBe(compiler);
    expect(completeStudioActivity([], "", "All systems are good.").finalContent).toBe("All systems are good.");
  });

  it.each([false, true])("filters premature summaries and internal notes across chunks, replay=%s", isReplay => {
    const parts = ["Checking the form.\n\nAll checks ", "pass. Here's a summary of what was built:",
      "\n\n**Sample** is live and fully ", "functional. The app features:",
      "\n\nThe delivery JSON already ", "exists and is well-formed. The fix is complete —", " `value`", "\n\nAdded `DELETE /api/items/:id` for probe ", "cleanup. ", "A test value survives.", "\n\nThe existing delivery ", "JSON is missing the required `persistence` array. The failures are:",
      "\n\n1. **Database persistence probe** — no section", "\n\n2. Browser completion ", "gate — same gap.", " More detail.",
      "\n\nReading the export JSON."];
    let msg: ChatMessage = { role: "assistant", content: "" };
    parts.forEach((content, i) => {
      msg = projectStudioTextChunk(msg, { activityId: "text:event-" + (i+1), content, isReplay });
    });
    expect(msg.content).toBe("Checking the form.\n\nReading the export JSON.");
    expect(msg.activityEvents?.at(-1)).toMatchObject({ content: msg.content });
  });
  it.each([false, true])("keeps public paragraphs around split internal notes, replay=%s", isReplay => {
    for (const start of ["", "I will check the form.\n\n"]) {
      let msg: ChatMessage = { role: "assistant", content: "" };
      let id = 0;
      const send = (content: string) => {
        msg = projectStudioTextChunk(msg, { activityId: "text:event-" + ++id, content, isReplay });
      };
      if (start) send(start);
      send("Fix the delivery ");
      send("JSON: add a proper ");
      send("`persistence` section with `selector` and `value`.");
      expect(msg.content).toBe(start.trim());
      expect(JSON.stringify(msg.activityEvents)).not.toMatch(/delivery|persistence|selector/);
      send("\n\nChecking a selector and value.");
      expect(msg.content).toBe(start + "Checking a selector and value.");
    }
  });
  it.each([false, true])("preserves paragraph boundaries split between tokens, replay=%s", isReplay => {
    let msg: ChatMessage = { role: "assistant", content: "" };
    const parts = ["I will check the form.", "\n", "\nFix the delivery ", "JSON.", "\n", "internal detail", "\n", "\nChecking the title."];
    parts.forEach((content, index) => {
      msg = projectStudioTextChunk(msg, { activityId: "text:event-" + (index + 1), content, isReplay });
      if (index >= 3 && index < 7) expect(msg.content).toBe("I will check the form.");
    });
    expect(msg.content).toBe("I will check the form.\n\nChecking the title.");
    expect(msg.activityEvents?.at(-1)).toMatchObject({ content: msg.content });
  });
  it("ignores an older bounded output snapshot", () => {
    const base: ChatMessage = { role: "assistant", content: "" };
    const newer = projectStudioToolCall(
      base,
      { id: "tool-1", name: "Bash", state: "running", meta: { output: "new", outputRevision: 3 } },
      { activityId: "tool:tool-1" }
    );
    const stale = projectStudioToolCall(
      newer,
      { id: "tool-1", name: "Bash", state: "running", meta: { output: "old", outputRevision: 2 } },
      { activityId: "tool:tool-1" }
    );
    expect(stale).toBe(newer);
    expect(stale.toolCalls?.[0]?.meta?.output).toBe("new");
  });

  it("does not regress a completed tool to running when a delayed output snapshot arrives", () => {
    const completed = projectStudioToolCall(
      { role: "assistant", content: "" },
      { id: "tool-1", name: "Bash", state: "done", meta: { text: "passed" } },
      { activityId: "tool:tool-1" }
    );
    const delayedOutput = projectStudioToolCall(
      completed,
      { id: "tool-1", name: "Bash", state: "running", meta: { output: "passed", outputRevision: 3 } },
      { activityId: "tool:tool-1" }
    );

    expect(delayedOutput.toolCalls?.[0]).toMatchObject({ state: "done", meta: { output: "passed", outputRevision: 3 } });
    expect(delayedOutput.activityEvents?.[0]).toMatchObject({ kind: "tool", state: "done" });
  });

  it("projects live and replayed narration through the same idempotent path", () => {
    const live = projectStudioTextChunk(
      { role: "assistant", content: "", turnId: "turn-1" },
      { activityId: "text:event-7", content: "Inspecting the current page.", isReplay: false }
    );
    const replay = projectStudioTextChunk(live, {
      activityId: "text:event-7",
      content: "Inspecting the current page.",
      isReplay: true,
    });

    expect(replay).toBe(live);
    expect(replay.activityEvents).toHaveLength(1);
  });

  it("upserts safe progress by progressId and preserves it through terminal projection", () => {
    const started = projectStudioTaskProgress(
      { role: "assistant", content: "", turnId: "turn-progress" },
      { progressId: "planning", stage: "planning-requested", state: "running" }
    );
    const updated = projectStudioTaskProgress(started, {
      progressId: "planning",
      stage: "plan-prepared",
      state: "completed",
    });
    const completed = projectStudioTurnCompletion(updated, { status: "completed", summary: "The plan was implemented." });

    expect(updated.activityEvents).toEqual([{ id: "progress:planning", kind: "progress", progressId: "planning", stage: "plan-prepared", state: "completed" }]);
    expect(completed.activityEvents).toEqual(updated.activityEvents);
  });

  it("seals every running progress row at the authoritative terminal boundary", () => {
    const active: ChatMessage = {
      role: "assistant",
      content: "",
      activityEvents: [{ id: "progress:impl", kind: "progress", progressId: "impl", stage: "implementation-preparing", state: "running" }],
    };

    expect(projectStudioTurnCompletion(active, { status: "completed", summary: "Done" }).activityEvents?.[0]).toMatchObject({ state: "completed" });
    expect(projectStudioTurnCompletion(active, { status: "failed", summary: "Failed" }).activityEvents?.[0]).toMatchObject({ state: "failed" });
    expect(projectStudioTurnCompletion(active, { status: "cancelled", summary: "Stopped" }).activityEvents?.[0]).toMatchObject({ state: "cancelled" });
  });

  it("keeps the authoritative final summary and task duration stable across terminal replay", () => {
    const active: ChatMessage = {
      role: "assistant",
      content: "Checking the current page.Final checks passed.",
      activityEvents: [
        { id: "text-1", kind: "text", content: "Checking the current page." },
        { id: "tool-1", kind: "tool", toolCallId: "tool-1", name: "Bash", state: "running" },
        { id: "text-2", kind: "text", content: "Final checks passed." },
      ],
      toolCalls: [{ id: "tool-1", name: "Bash", state: "running" }],
    };
    const completed = projectStudioTurnCompletion(active, {
      durationMs: 72_000,
      summary: "The requested page is complete and verified.",
      emptySummary: "Fallback",
    });
    const replayedTerminal = projectStudioTurnCompletion(completed, {
      durationMs: 72_000,
      emptySummary: "Fallback",
    });

    expect(completed.content).toBe("The requested page is complete and verified.");
    expect(completed.turnStatus).toBe("completed");
    expect(completed.thinkingDurationMs).toBe(72_000);
    expect(completed.activityEvents).toEqual([
      { id: "text-1", kind: "text", content: "Checking the current page." },
      { id: "tool-1", kind: "tool", toolCallId: "tool-1", name: "Bash", state: "done" },
      { id: "text-2", kind: "text", content: "Final checks passed." },
    ]);
    expect(replayedTerminal).toEqual(completed);
  });

  it("does not promote cumulative provider process text to the terminal summary", () => {
    const process = "Checking the current page. The user's request is to rebuild the settings panel. I will inspect every file before editing.";
    const active: ChatMessage = {
      role: "assistant",
      content: process,
      activityEvents: [
        { id: "text-1", kind: "text", content: "Checking the current page." },
        { id: "tool-1", kind: "tool", toolCallId: "tool-1", name: "Read", state: "done" },
        { id: "text-2", kind: "text", content: process },
      ],
    };

    const completed = projectStudioTurnCompletion(active, {
      durationMs: 42_000,
      emptySummary: "The requested changes are complete.",
    });

    expect(completed.content).toBe("The requested changes are complete.");
    expect(completed.content).not.toContain("The user's request");
    expect(completed.activityEvents).toEqual([
      { id: "text-1", kind: "text", content: "Checking the current page." },
      { id: "tool-1", kind: "tool", toolCallId: "tool-1", name: "Read", state: "done" },
      { id: "text-2", kind: "text", content: process },
    ]);
  });

  it("projects live and replayed cumulative process through the same terminal-summary boundary", () => {
    const project = (isReplay: boolean) => {
      const narrated = projectStudioTextChunk(
        { role: "assistant", content: "", turnId: "turn-1" },
        { activityId: "text-1", content: "Checking the current page.", isReplay }
      );
      const withTool = projectStudioToolCall(
        narrated,
        { id: "tool-1", name: "Read", state: "done", meta: { summary: "app/page.tsx" } },
        { activityId: "tool:tool-1" }
      );
      const cumulative = projectStudioTextChunk(withTool, {
        activityId: "text-2",
        content: "Checking the current page. The user's request is to rewrite the settings page, and I will keep analyzing the implementation.",
        isReplay,
      });
      return projectStudioTurnCompletion(cumulative, {
        durationMs: 31_000,
        summary: "The settings page is complete and verified.",
        emptySummary: "This run has finished.",
      });
    };

    const live = project(false);
    const replay = project(true);

    expect(replay).toEqual(live);
    expect(live.content).toBe("The settings page is complete and verified.");
    expect(live.contentFinalized).toBe(true);
    expect(live.activityEvents?.map((event) => event.id)).toEqual(["text-1", "tool:tool-1"]);
  });

  it("does not append cumulative provider snapshots to either live or replay activity", () => {
    for (const isReplay of [false, true]) {
      const narrated = projectStudioTextChunk(
        { role: "assistant", content: "", turnId: "turn-1" },
        { activityId: "text-1", content: "Inspecting the current page.", isReplay }
      );
      const withTool = projectStudioToolCall(narrated, { id: "tool-1", name: "Read", state: "done" }, { activityId: "tool:tool-1" });
      const cumulative = projectStudioTextChunk(withTool, {
        activityId: "text-2",
        content: "Inspecting the current page. The user's request is to expose a provider configuration key, so I will reason through the implementation.",
        isReplay,
      });

      expect(cumulative.activityEvents?.map((event) => event.id)).toEqual(["text-1", "tool:tool-1"]);
    }
  });
});
