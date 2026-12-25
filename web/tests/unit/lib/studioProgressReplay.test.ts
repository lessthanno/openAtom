import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/lib/types";
import { normalizeChatMessage } from "@/lib/normalizeChatMessage";
import { parseStudioProgressActivity } from "@/lib/studioActivityTimeline";
import { clearStudioReconnectPhase, studioLiveAction, studioProgressNote } from "@/lib/studioLivePhase";
import { projectStudioTaskProgress, projectStudioTextChunk } from "@/lib/studioTurnProjection";

const blank: ChatMessage = { role: "assistant", content: "" };
const chunk = (message: ChatMessage, seq: number, content: string, isReplay = false) =>
  projectStudioTextChunk(message, { activityId: "text:event-" + seq, content, isReplay });
const progress = (message: ChatMessage, progressId: string, stage: string, progressState = "running") =>
  projectStudioTaskProgress(message, parseStudioProgressActivity({
    type: "task_progress", progressId, stage, progressState, content: "private payload", meta: { text: "private command" }
  })!);

describe("Studio live status and recovery", () => {
  it("deduplicates coalesced narration after save and replay without dropping a new repeated token", () => {
    const initial = chunk(chunk(blank, 3, "Checking"), 4, " the list");
    const restored = normalizeChatMessage(JSON.parse(JSON.stringify(initial)))!;
    expect(chunk(restored, 3, "Checking", true)).toBe(restored);
    expect(chunk(restored, 4, " the list", true)).toBe(restored);
    const continued = chunk(restored, 5, " the", true);
    expect(continued.content).toEqual("Checking the list the");
    expect(continued.activityEvents).toMatchObject([{ content: "Checking the list the", throughEventId: 5 }]);
    expect(chunk(continued, 4, " the list")).toBe(continued);
  });

  it("preserves an authoritative answer while backfilling historical narration", () => {
    const completed = { ...blank, contentFinalized: true, content: "All set." };
    expect(chunk(completed, 8, "Checking the view.", true).content).toEqual("All set.");
    expect(chunk(blank, 3, "<function_calls>internal</function_calls>")).toBe(blank);
    expect(chunk(blank, 4, "The user's request is to build an app.")).toBe(blank);
  });

  it("advances only on typed stages and distinguishes a repair from rechecking", () => {
    const first = progress(blank, "verification:1", "verification-running");
    expect(studioLiveAction(first.activityEvents)).toBe("Checking the app…");
    const found = progress(first, "verification:1", "verification-needs-repair", "completed");
    expect(progress(found, "verification:1", "verification-running")).toBe(found);
    expect(studioLiveAction(found.activityEvents)).toBe("App checks found issues.");
    const fixing = progress(found, "repair:2", "repair-running");
    expect(studioLiveAction(fixing.activityEvents)).toMatch(/Fixing/);
    const fixed = progress(fixing, "repair:2", "repair-running", "completed");
    const again = progress(fixed, "verification:2", "verification-running");
    expect(studioLiveAction(again.activityEvents)).toBe("Rechecking the app…");
    const passed = progress(again, "verification:2", "verification-passed", "completed");
    expect(passed.activityEvents?.map((event) => event.kind === "progress" && studioProgressNote(event))).toEqual([
      "App checks found issues.", "Attempted an automatic fix.", "App checks passed."
    ]);
    const saving = progress(passed, "finalization", "finalization-running");
    expect(JSON.stringify(saving)).not.toContain("private");
    expect(studioLiveAction(saving.activityEvents)).toBe("Finalizing the app…");
    expect(studioLiveAction(saving.activityEvents, "Build connection interrupted. Reconnecting…")).toBe("Reconnecting…");
    expect(studioLiveAction(saving.activityEvents, "Stopping build…")).toBe("Stopping build…");
  });

  it("does not reactivate an obsolete request or a terminal turn", () => {
    const plan = progress(blank, "planning", "planning-response-received");
    expect(progress(plan, "planning", "planning-requested")).toBe(plan);
    const ended: ChatMessage = { ...blank, turnStatus: "failed" };
    expect(progress(ended, "repair:1", "repair-running")).toBe(ended);
  });

  it("never copies raw tool metadata or phase strings to the status", () => {
    expect(studioLiveAction([{ id: "t", kind: "tool", name: "Bash", state: "running", meta: { text: "private" } }], "private")).toBe("Running a command…");
    expect(studioLiveAction([], "Starting preview private")).toBe("Starting preview…");
    expect(clearStudioReconnectPhase("Reconnecting to build…")).toBe("");
    expect(clearStudioReconnectPhase("Build connection interrupted. Reconnecting…")).toBe("");
    expect(clearStudioReconnectPhase("Stopping build…")).toBe("Stopping build…");
  });
});
