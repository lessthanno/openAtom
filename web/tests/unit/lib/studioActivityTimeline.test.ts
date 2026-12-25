import { describe, expect, it } from "vitest";

import {
  appendStudioTextActivity,
  buildStudioCompletionFallback,
  classifyStudioToolKind,
  isStudioBackgroundPersistActivity,
  completeStudioActivity,
  formatStudioProseForDisplay,
  normalizeStudioToolOutput,
  parseStudioProgressActivity,
  projectStudioActivityTimeline,
  repairLegacyStudioNarration,
  sanitizeStudioActivityNarration,
  sanitizeStudioNarration,
  studioAssistantContentForDisplay,
  summarizeStudioToolGroup,
  upsertStudioProgressActivity,
  upsertStudioToolActivity,
  isStudioKernelProgressCopy,
  isStudioLiveStatusSnapshot,
  withoutStudioLivePhaseActivity,
} from "@/lib/studioActivityTimeline";

describe("Studio activity timeline", () => {
  it("recognizes internal command summaries without hiding normal shell commands", async () => {
    const { INTERNAL_ACTIVITY_REFERENCE } = await import("@/lib/activity/narration");
    expect(INTERNAL_ACTIVITY_REFERENCE.test("# POST an item then GET to confirm persistence PROBE=test")).toBe(true);
    expect(sanitizeStudioActivityNarration("Reading the form.\n\nThe existing delivery JSON is missing a required field.\n\n1. **Database persistence probe** — missing steps.\n\n2. Browser completion gate — same gap.\n\nChecking the title.")).toBe("Reading the form.\n\nChecking the title.");
    expect(INTERNAL_ACTIVITY_REFERENCE.test("npm run build")).toBe(false);
    expect(sanitizeStudioActivityNarration("Reading the form.\n\nAdded `DELETE /api/items/:id` for probe cleanup.")).toBe("Reading the form.");
  });
  it.each(["Fix the delivery JSON: add a proper `probe`.", "Now fix the **delivery JSON**. The `selector` changed.", "The `probe` needs a `selector`, `value` and `persistence`.", "All clean.", "All clean. Now write the delivery JSON:", "Preparing the delivery manifest.", "Example is live and fully wired.", "The delivery probes use {{probeToken}}.", "The application is now complete!", "Checking .atoms-delivery.json", "Read CLAUDE.md", "Use __PROBE_ID__"])(
    "keeps unverified completion and internal material out of progress: %s", text => {
      expect(sanitizeStudioActivityNarration(text)).toBe("");
      expect(sanitizeStudioActivityNarration("Checking the saved title.")).toBe("Checking the saved title.");
    }
  );
  it("keeps application JSON and delivery tracking updates visible", () => {
    const note = "Updating the JSON export for delivery tracking.";
    expect(sanitizeStudioActivityNarration(note)).toBe(note);
  });
  it("hydrates only allowlisted durable progress facts", () => {
    expect(parseStudioProgressActivity({ kind: "progress", progressId: "planning", stage: "planning-requested", state: "running" })).toEqual({
      id: "progress:planning",
      kind: "progress",
      progressId: "planning",
      stage: "planning-requested",
      state: "running",
    });
    expect(parseStudioProgressActivity({ type: "task_progress", progressId: "planning", stage: "private-reasoning", progressState: "running" })).toBeNull();
    expect(parseStudioProgressActivity({ type: "task_progress", progressId: "planning", stage: "plan-prepared", progressState: "unknown" })).toBeNull();
  });

  it("hydrates and preserves implementation, verification, repair, and finalization milestones", () => {
    const implementation = parseStudioProgressActivity({
      type: "task_progress",
      progressId: "implementation",
      stage: "implementation-running",
      progressState: "running",
    });
    const verification = parseStudioProgressActivity({
      type: "task_progress",
      progressId: "verification:1",
      stage: "verification-running",
      progressState: "running",
    });
    const repair = parseStudioProgressActivity({
      type: "task_progress",
      progressId: "repair:2",
      stage: "repair-running",
      progressState: "running",
    });
    const verified = parseStudioProgressActivity({
      type: "task_progress",
      progressId: "verification:2",
      stage: "verification-passed",
      progressState: "completed",
    });
    const finalizing = parseStudioProgressActivity({
      type: "task_progress",
      progressId: "finalization",
      stage: "finalization-running",
      progressState: "running",
    });

    expect(implementation?.stage).toBe("implementation-running");
    expect(verification?.stage).toBe("verification-running");
    expect(repair?.stage).toBe("repair-running");
    expect(verified?.stage).toBe("verification-passed");
    expect(finalizing?.stage).toBe("finalization-running");

    const timeline = [implementation, verification, repair, verified, finalizing].reduce(
      (events, progress) => (progress ? upsertStudioProgressActivity(events, progress) : events),
      undefined as ReturnType<typeof upsertStudioProgressActivity> | undefined
    );
    expect(timeline?.map((event) => (event.kind === "progress" ? event.progressId : event.id))).toEqual([
      "implementation",
      "verification:1",
      "repair:2",
      "verification:2",
      "finalization",
    ]);
  });

  it("keeps saving visible until the final outcome is confirmed", () => {
    const events = upsertStudioProgressActivity([{ id: "edit-1", kind: "tool", name: "Edit", state: "done", meta: { summary: "app/page.tsx" } }], {
      progressId: "finalization",
      stage: "finalization-running",
      state: "running",
    });
    expect(isStudioBackgroundPersistActivity(events)).toBe(true);
    expect(projectStudioActivityTimeline(events).liveProgress).toMatchObject({ stage: "finalization-running" });
  });
  it("repairs only known text joins from legacy flattened histories", () => {
    expect(repairLegacyStudioNarration("Do not fullyrewrite the page.Good. Now verify.")).toBe("Do not fully rewrite the page. Good. Now verify.");
  });

  it("formats inline enumerated summaries as readable bullet lists", () => {
    expect(formatStudioProseForDisplay("Successfully completed two changes: ① update the primary color; ② update the title and leave other behavior unchanged.")).toBe(
      "Successfully completed two changes:\n\n- update the primary color\n\n- update the title and leave other behavior unchanged."
    );
    expect(formatStudioProseForDisplay("Result: 1. Update the color 2. Update the title 3. Verify the build")).toBe(
      "Result:\n\n- Update the color\n\n- Update the title\n\n- Verify the build"
    );
  });

  it("promotes bold section labels into headings without rewriting fenced code", () => {
    expect(formatStudioProseForDisplay("**Root cause**: ETH is missing data. **Fix**: restore close.")).toBe(
      "### Root cause\n\nETH is missing data.\n\n### Fix\n\nrestore close."
    );
    expect(formatStudioProseForDisplay("Keep **inline** emphasis, and **Root cause**: split the label.")).toBe(
      "Keep **inline** emphasis, and\n\n### Root cause\n\nsplit the label."
    );
    const fenced = "```text\n**Root cause**: keep\n```";
    expect(formatStudioProseForDisplay(fenced)).toBe(fenced);
  });

  it("does not reflow versions or fenced code", () => {
    const content = "Uses Next.js 16.2.6 and React 19.\n\n```text\n① keep；② keep\n```";
    expect(formatStudioProseForDisplay(content)).toBe(content);
  });

  it("hides internal request restatements while retaining concise progress narration", () => {
    const leakedReasoning = 'The user\'s question is: **"似乎没有可以填写配置的key"** — they want to use a model. The fix: add an API Key Settings panel.';

    expect(sanitizeStudioNarration(leakedReasoning)).toBe("");
    expect(sanitizeStudioNarration("I will first inspect the current model configuration and request path.")).toBe(
      "I will first inspect the current model configuration and request path."
    );
    expect(sanitizeStudioNarration("现在我理解了问题。用户说“没有表格走势”，意思是缺少价格数据表格。")).toBe("");
    expect(sanitizeStudioNarration("现在我了解了现有结构。需要解决三个问题：")).toBe("");
    expect(appendStudioTextActivity(undefined, { id: "internal-1", content: leakedReasoning, isReplay: true })).toEqual([]);
  });

  it("hides only fixed preview-status boilerplate from the activity lane", () => {
    for (const boilerplate of ["Good, preview is live.", "Great — the preview is ready!", "Preview is working now."]) {
      expect(sanitizeStudioActivityNarration(boilerplate)).toBe("");
    }

    expect(sanitizeStudioActivityNarration("Preview is live at the restored URL, so I am checking the saved draft next.")).toBe(
      "Preview is live at the restored URL, so I am checking the saved draft next."
    );
    expect(sanitizeStudioActivityNarration("Let me read the relevant files first.")).toBe("");
    expect(sanitizeStudioActivityNarration("所有检查通过！以下是构建完成的总结：\n\nBTC 价格走势图已成功构建并上线。")).toBe("");
  });

  it("drops preview-status boilerplate consistently for live and replay without changing finalized summaries", () => {
    for (const isReplay of [false, true]) {
      expect(appendStudioTextActivity(undefined, { id: "preview-1", content: "Good, preview is live.", isReplay })).toEqual([]);
    }

    expect(studioAssistantContentForDisplay("Good, preview is live.", [{ id: "tool-1", kind: "tool", name: "Read", state: "done" }], true)).toBe(
      "Good, preview is live."
    );
  });

  it("preserves narration and tools in SSE arrival order", () => {
    let events = appendStudioTextActivity(undefined, {
      id: "text-1",
      content: "Let me first read the existing files.",
      isReplay: false,
    });
    events = upsertStudioToolActivity(events, {
      id: "tool-read",
      toolCallId: "read-1",
      name: "Read",
      state: "running",
      meta: { summary: "app/globals.css" },
    });
    events = upsertStudioToolActivity(events, {
      id: "tool-read",
      toolCallId: "read-1",
      name: "Read",
      state: "done",
      meta: { summary: "app/globals.css" },
    });
    events = appendStudioTextActivity(events, {
      id: "text-2",
      content: "The accent color should change to grass green.",
      isReplay: false,
    });
    events = upsertStudioToolActivity(events, {
      id: "tool-edit",
      toolCallId: "edit-1",
      name: "Edit",
      state: "done",
      meta: { summary: "app/globals.css" },
    });

    expect(events.map((event) => (event.kind === "text" ? event.content : event.name))).toEqual([
      "Let me first read the existing files.",
      "Read",
      "The accent color should change to grass green.",
      "Edit",
    ]);
  });

  it("moves only the trailing text after the last tool into the final response", () => {
    const events = [
      { id: "text-1", kind: "text" as const, content: "Inspecting the files." },
      { id: "tool-1", kind: "tool" as const, toolCallId: "read-1", name: "Read", state: "done" as const },
      { id: "text-2", kind: "text" as const, content: "I found the color token." },
      { id: "tool-2", kind: "tool" as const, toolCallId: "edit-1", name: "Edit", state: "done" as const },
      { id: "text-final", kind: "text" as const, content: "Updated the theme and verified the build." },
    ];

    const result = completeStudioActivity(
      events,
      events
        .filter((event) => event.kind === "text")
        .map((event) => event.content)
        .join("")
    );

    expect(result.finalContent).toBe("Updated the theme and verified the build.");
    expect(result.activityEvents.map((event) => (event.kind === "text" ? event.content : event.name))).toEqual([
      "Inspecting the files.",
      "Read",
      "I found the color token.",
      "Edit",
      "Updated the theme and verified the build.",
    ]);
  });

  it("keeps a trailing summary even when progress milestones arrive after the last tool", () => {
    const result = completeStudioActivity(
      [
        { id: "text-1", kind: "text", content: "Inspecting the current file structure." },
        { id: "tool-1", kind: "tool", toolCallId: "read-1", name: "Read", state: "done" },
        { id: "text-final", kind: "text", content: "Added a price trend table under the chart." },
        { id: "progress:verified", kind: "progress", progressId: "verification", stage: "verification-passed", state: "completed" },
        { id: "progress:final", kind: "progress", progressId: "finalization", stage: "finalization-running", state: "failed" },
      ],
      "Inspecting the current file structure.Added a price trend table under the chart."
    );

    expect(result.finalContent).toBe("Added a price trend table under the chart.");
    expect(result.activityEvents.map((event) => (event.kind === "progress" ? event.stage : event.kind === "text" ? event.content : event.name))).toEqual([
      "Inspecting the current file structure.",
      "Read",
      "Added a price trend table under the chart.",
      "verification-passed",
      "finalization-running",
    ]);
  });

  it("reassembles trailing SSE text chunks without inventing line breaks", () => {
    const result = completeStudioActivity(
      [
        { id: "tool-1", kind: "tool", toolCallId: "edit-1", name: "Edit", state: "done" },
        { id: "text-final-1", kind: "text", content: "Updated the accent color." },
        { id: "text-final-2", kind: "text", content: "Verified the resulting build." },
      ],
      ""
    );

    expect(result.finalContent).toBe("Updated the accent color.\n\nVerified the resulting build.");
  });

  it("merges contiguous live text chunks but preserves tool boundaries", () => {
    let events = appendStudioTextActivity(undefined, { id: "text-1", content: "Next.js `^", isReplay: false });
    events = appendStudioTextActivity(events, { id: "text-2", content: "16.2.6`", isReplay: false });
    events = upsertStudioToolActivity(events, { id: "tool-1", toolCallId: "read-1", name: "Read", state: "done" });
    events = appendStudioTextActivity(events, { id: "text-3", content: "Done.", isReplay: false });

    expect(events).toEqual([
      { id: "text-1", kind: "text", content: "Next.js `^16.2.6`" },
      { id: "tool-1", kind: "tool", toolCallId: "read-1", name: "Read", state: "done" },
      { id: "text-3", kind: "text", content: "Done." },
    ]);
  });

  it("keeps completed narration sentences in separate paragraphs", () => {
    let events = appendStudioTextActivity(undefined, { id: "text-1", content: "Confirming the scope first.", isReplay: false });
    events = appendStudioTextActivity(events, { id: "text-2", content: "You skipped the clarification questions.", isReplay: false });
    expect(events).toEqual([{ id: "text-1", kind: "text", content: "Confirming the scope first.\n\nYou skipped the clarification questions." }]);
  });

  it("preserves whitespace at SSE chunk boundaries", () => {
    let events = appendStudioTextActivity(undefined, { id: "text-1", content: "Now let me fully", isReplay: false });
    events = appendStudioTextActivity(events, { id: "text-2", content: " rewrite the page", isReplay: false });
    events = appendStudioTextActivity(events, { id: "text-3", content: " and create the data layer, ", isReplay: false });
    events = appendStudioTextActivity(events, { id: "text-4", content: "API route.", isReplay: false });

    expect(events).toEqual([
      {
        id: "text-1",
        kind: "text",
        content: "Now let me fully rewrite the page and create the data layer, API route.",
      },
    ]);
  });

  it("provides a durable localized completion summary when the model ends without final text", () => {
    const fallback = buildStudioCompletionFallback(
      [
        { action: "Edited", path: "components/SettingsModal.tsx" },
        { action: "Edited", path: "app/api/copilot/route.ts" },
      ],
      "zh"
    );
    const result = completeStudioActivity([{ id: "tool-1", kind: "tool", toolCallId: "edit-1", name: "Edit", state: "done" }], "", undefined, fallback);

    expect(result.finalContent).toContain("The requested changes are complete");
    expect(result.finalContent).toContain("2 files were updated");
  });

  it("deduplicates replayed text and tool updates", () => {
    const textOnce = appendStudioTextActivity(undefined, { id: "event-10", content: "Inspecting.", isReplay: false });
    const textReplay = appendStudioTextActivity(textOnce, { id: "event-10", content: "Inspecting.", isReplay: true });
    const toolOnce = upsertStudioToolActivity(textReplay, { id: "tool-1", toolCallId: "call-1", name: "Read", state: "running" });
    const toolDone = upsertStudioToolActivity(toolOnce, { id: "tool-1", toolCallId: "call-1", name: "Read", state: "done" });

    expect(textReplay).toHaveLength(1);
    expect(toolDone).toHaveLength(2);
    expect(toolDone[1]).toMatchObject({ kind: "tool", state: "done" });
  });

  it("normalizes and bounds replayed terminal output", () => {
    expect(normalizeStudioToolOutput({ content: "\u001b[32mpassed\u001b[0m", truncated: false })).toEqual({
      content: "passed",
      truncated: false,
    });
    expect(normalizeStudioToolOutput({ content: "123456789", truncated: false }, 6)).toEqual({
      content: "456789",
      truncated: true,
    });
  });

  it("replaces a stale running stage with the confirmed check outcome and groups tools under narration", () => {
    const { groups, liveProgress } = projectStudioActivityTimeline([
      { id: "progress:implementation", kind: "progress", progressId: "implementation", stage: "implementation-running", state: "running" },
      { id: "text-1", kind: "text", content: "Inspecting the current file structure." },
      { id: "search-1", kind: "tool", name: "Grep", state: "done", meta: { summary: "app/**/*.tsx" } },
      { id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } },
      { id: "text-2", kind: "text", content: "Checking the API routes next." },
      { id: "read-2", kind: "tool", name: "Read", state: "running", meta: { summary: "lib/db.ts" } },
      { id: "progress:verified", kind: "progress", progressId: "verification", stage: "verification-passed", state: "completed" },
    ]);

    expect(liveProgress).toBeNull();
    expect(groups).toEqual([
      {
        kind: "work",
        id: "text-1",
        narration: { id: "text-1", kind: "text", content: "Inspecting the current file structure." },
        tools: [expect.objectContaining({ id: "search-1", name: "Grep" }), expect.objectContaining({ id: "read-1", name: "Read" })],
      },
      {
        kind: "work",
        id: "text-2",
        narration: { id: "text-2", kind: "text", content: "Checking the API routes next." },
        tools: [expect.objectContaining({ id: "read-2", name: "Read", state: "running" })],
      },
      expect.objectContaining({ id: "progress:verified", narration: expect.objectContaining({ content: expect.any(String) }), tools: [] }),
    ]);
    expect(summarizeStudioToolGroup(groups[0] && groups[0].kind === "work" ? groups[0].tools : [], "zh")).toBe("Read 1 · Search 1");
    expect(classifyStudioToolKind("Grep")).toBe("search");
  });

  it("never treats kernel bookkeeping sentences as model-authored timeline copy", () => {
    expect(isStudioKernelProgressCopy("Requested changes implemented")).toBe(true);
    expect(isStudioKernelProgressCopy("Implementing the requested changes…")).toBe(true);
    expect(isStudioKernelProgressCopy("Verification found issues")).toBe(true);
    expect(isStudioKernelProgressCopy("Saving your app… Preview is already available.")).toBe(true);
    expect(isStudioKernelProgressCopy("I will add the gold price API first.")).toBe(false);
  });

  it("keeps kernel progress off the conversation work list after the live tail is gone", () => {
    const { groups, liveProgress } = projectStudioActivityTimeline([
      { id: "progress:implementation", kind: "progress", progressId: "implementation", stage: "implementation-running", state: "completed" },
      { id: "text-1", kind: "text", content: "Inspecting the current file structure." },
      { id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } },
      { id: "progress:final", kind: "progress", progressId: "finalization", stage: "finalization-running", state: "failed" },
    ]);

    expect(liveProgress).toBeNull();
    expect(groups).toEqual([
      {
        kind: "work",
        id: "text-1",
        narration: { id: "text-1", kind: "text", content: "Inspecting the current file structure." },
        tools: [expect.objectContaining({ id: "read-1", name: "Read" })],
      },
    ]);
  });

  it("does not treat a finalized cumulative transcript as the public answer", () => {
    const events = [
      { id: "text-1", kind: "text" as const, content: "I will build a BTC price chart and start with the preview frame." },
      { id: "tool-1", kind: "tool" as const, name: "Write", state: "done" as const, meta: { summary: "app/page.tsx" } },
      { id: "text-2", kind: "text" as const, content: "The preview frame is live. Next I will create an API route that fetches BTC data from CoinGecko." },
      { id: "tool-2", kind: "tool" as const, name: "Write", state: "done" as const, meta: { summary: "app/api/btc-price/route.ts" } },
    ];
    const dump =
      `${events[0].kind === "text" ? events[0].content : ""}${events[2].kind === "text" ? events[2].content : ""}All checks passed. Here is the build completion summary: the BTC price chart was built successfully and is live.`.repeat(
        3
      );

    expect(studioAssistantContentForDisplay(dump, events, true)).toBe("");
  });

  it("displays the final answer even though the append-only timeline retains it", () => {
    const answer = "The price card renders the quote and its refresh handler fetches the latest value.";
    const events = [
      { id: "progress", kind: "text" as const, content: "I will inspect the price card." },
      { id: "read", kind: "tool" as const, name: "Read", state: "done" as const },
      { id: "answer", kind: "text" as const, content: answer },
    ];
    const completed = completeStudioActivity(events, "", answer);
    expect(studioAssistantContentForDisplay(completed.finalContent, completed.activityEvents, true)).toBe(answer);
    expect(completed.activityEvents).toEqual(events);
    expect(studioAssistantContentForDisplay("", events, true)).toBe(answer);
    expect(studioAssistantContentForDisplay("", events, false)).toBe("");
  });

  it("does not classify a detailed final answer as process text just because it is long", () => {
    const answer = "The price display and refresh behavior are implemented in the card component. ".repeat(24).trim();
    const events = [{ id: "read", kind: "tool" as const, name: "Read", state: "done" as const }];
    expect(studioAssistantContentForDisplay(answer, events, true)).toBe(answer);
    expect(studioAssistantContentForDisplay(answer, [...events, { id: "answer", kind: "text", content: answer }], true)).toBe(answer);
  });

  it("treats waiting-for-model heartbeats as live status, not timeline rows", () => {
    expect(isStudioLiveStatusSnapshot("Waiting for the model to produce the next step… (5s)")).toBe(true);
    expect(isStudioLiveStatusSnapshot("Thinking…")).toBe(true);
    expect(isStudioLiveStatusSnapshot("Working…")).toBe(true);
    expect(isStudioLiveStatusSnapshot("Working on the homepage next.")).toBe(false);
    expect(isStudioLiveStatusSnapshot("Requested changes implemented")).toBe(true);
    expect(isStudioLiveStatusSnapshot("Let me first inspect the current app code.")).toBe(false);
    expect(
      withoutStudioLivePhaseActivity([
        { id: "text:event-12", kind: "text", content: "Waiting for the model to produce the next step… (5s)" },
        { id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } },
      ])
    ).toEqual([{ id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } }]);
  });
});
