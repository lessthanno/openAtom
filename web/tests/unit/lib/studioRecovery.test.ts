import { describe, expect, it } from "vitest";

import {
  hasResumableStudioConversation,
  isLiveStudioRuntimeState,
  latestStudioRetryPrompt,
  nextStudioSandboxRecoveryAttempt,
  prepareStudioActiveTurnHistory,
  prepareStudioPersistedHistory,
  prepareStudioRetryHistory,
  settleStudioRetryHistory,
  shouldAutoStartPendingStudioPrompt,
  shouldAutoResumeStudioConversation,
  STUDIO_CONVERSATION_RESUME_MESSAGE,
} from "@/lib/studioRecovery";

describe("Studio conversation recovery", () => {
  it("does not create a second turn when a saved conversation has no build", () => {
    const messages = [
      { role: "user", content: "Build a one-page BP workbench." },
      { role: "user", content: "卡住了" },
    ];

    expect(hasResumableStudioConversation(messages)).toBe(true);
    expect(
      shouldAutoResumeStudioConversation({
        messages,
        pendingInitialPrompt: "",
        hasPersistedBuild: false,
      })
    ).toBe(false);
  });

  it("does not auto-resume an empty editor or replace an initial prompt or persisted build", () => {
    expect(hasResumableStudioConversation([{ role: "assistant", content: "Draft plan" }])).toBe(false);
    expect(
      shouldAutoResumeStudioConversation({
        messages: [{ role: "user", content: "Build a dashboard" }],
        pendingInitialPrompt: "Build a dashboard",
        hasPersistedBuild: false,
      })
    ).toBe(false);
    expect(
      shouldAutoResumeStudioConversation({
        messages: [{ role: "user", content: "Change the chart" }],
        pendingInitialPrompt: "",
        hasPersistedBuild: true,
      })
    ).toBe(false);
  });

  it("starts a pending initial build even when session creation already persisted the user message", () => {
    expect(
      shouldAutoStartPendingStudioPrompt({
        pendingInitialPrompt: "Build a one-page BP workbench.",
        hasAssistantHistory: false,
        hasPersistedBuild: false,
      })
    ).toBe(true);

    expect(
      shouldAutoStartPendingStudioPrompt({
        pendingInitialPrompt: "Build a one-page BP workbench.",
        hasAssistantHistory: true,
        hasPersistedBuild: false,
      })
    ).toBe(false);

    expect(
      shouldAutoStartPendingStudioPrompt({
        pendingInitialPrompt: "Build a one-page BP workbench.",
        hasAssistantHistory: false,
        hasPersistedBuild: false,
        hasRestorableSnapshot: true,
      })
    ).toBe(false);
  });

  it("does not treat a database-only saved runtime id as live", () => {
    expect(isLiveStudioRuntimeState("saved")).toBe(false);
    expect(isLiveStudioRuntimeState("expired")).toBe(false);
    expect(isLiveStudioRuntimeState("active")).toBe(true);
    expect(isLiveStudioRuntimeState("restoring")).toBe(true);
    expect(isLiveStudioRuntimeState("deploying")).toBe(true);
  });

  it("does not let an unverified sandbox reset the preview recovery limit", () => {
    expect(nextStudioSandboxRecoveryAttempt(1, "sandbox-prepared")).toBe(1);
    expect(nextStudioSandboxRecoveryAttempt(1, "preview-stale")).toBe(2);
    expect(nextStudioSandboxRecoveryAttempt(2, "preview-verified")).toBe(0);
  });

  it("retries the real user request and removes stale failure UI context", () => {
    const originalRequest = "Build a one-page BP workbench.";
    const messages = [
      { role: "user", content: originalRequest },
      {
        role: "assistant",
        content: 'impl: Claude SDK failed at turn 0 (401 {"type":"authentication_error","message":"User not found."})',
      },
      { role: "user", content: STUDIO_CONVERSATION_RESUME_MESSAGE },
      {
        role: "assistant",
        content: "",
        agent: { key: "impl", name: "Implementation", role: "Coder" },
      },
      { role: "user", content: originalRequest },
      {
        role: "assistant",
        content: "Provider unavailable",
        problem: { kind: "studio-error", title: "AI service sign-in failed", message: "Retry later" },
      },
    ];

    expect(latestStudioRetryPrompt(messages, STUDIO_CONVERSATION_RESUME_MESSAGE)).toBe(originalRequest);
    expect(prepareStudioRetryHistory(messages)).toEqual([{ role: "user", content: originalRequest }]);
  });

  it("settles an accepted retry without deleting the replayed SSE timeline", () => {
    const messages = [
      { role: "user", content: "Build a dashboard" },
      { role: "assistant", content: "Inspecting the existing files" },
      { role: "assistant", content: "Implemented the chart and verified the build" },
      { role: "user", content: STUDIO_CONVERSATION_RESUME_MESSAGE },
      {
        role: "assistant",
        content: "Provider unavailable",
        problem: { kind: "studio-error", title: "Build failed" },
      },
    ];

    expect(settleStudioRetryHistory(messages)).toEqual([
      { role: "user", content: "Build a dashboard" },
      { role: "assistant", content: "Inspecting the existing files" },
      { role: "assistant", content: "Implemented the chart and verified the build" },
      {
        role: "assistant",
        content: "Provider unavailable",
        problem: { kind: "studio-error", title: "Build failed" },
      },
    ]);
  });

  it("preserves every prior activity event when a later retry is accepted", () => {
    const messages = [
      { role: "user", content: "Build a dashboard" },
      {
        role: "assistant",
        content: "",
        turnStatus: "failed",
        activityEvents: [
          { id: "read-1", kind: "tool", name: "Read", state: "done" },
          { id: "edit-1", kind: "tool", name: "Edit", state: "error" },
        ],
      },
      { role: "user", content: "Try the build again" },
    ];

    expect(settleStudioRetryHistory(messages)).toEqual(messages);
  });

  it("does not erase a durable failed terminal during preview restore", () => {
    const messages = [
      { role: "user", content: "Build a dashboard" },
      {
        role: "assistant",
        content: "",
        turnStatus: "failed",
        problem: { kind: "studio-error", title: "Build failed" },
      },
    ];

    expect(settleStudioRetryHistory(messages)).toEqual(messages);
  });

  it("keeps a superseded failed attempt while the newer turn is active", () => {
    const user = { role: "user", content: "Build a customer interview repository" };
    const currentActivity = { role: "assistant", content: "Reading the existing files", turnId: "turn-new" };
    const messages = [
      user,
      { role: "assistant", content: "", turnId: "turn-old", turnStatus: "failed" },
      { role: "assistant", content: "Studio completion verification failed." },
      currentActivity,
    ];

    expect(prepareStudioActiveTurnHistory(messages, "turn-new")).toEqual(messages);
  });

  it("adds an assistant marker even when the accepted user bubble already owns the turnId", () => {
    const messages = [
      { role: "user", content: "Build a dashboard" },
      { role: "assistant", content: "The previous build failed", turnId: "turn-old", turnStatus: "failed" },
      { role: "user", content: "Change the heading to Hello", turnId: "turn-new" },
    ];

    expect(prepareStudioActiveTurnHistory(messages, "turn-new", 99)).toEqual([
      ...messages,
      { role: "assistant", content: "", turnId: "turn-new", turnStartedAt: 99 },
    ]);
  });

  it("adds a current-turn marker without replacing the previous completed timeline", () => {
    const messages = [
      { role: "user", content: "Build a community intelligence agent" },
      {
        role: "assistant",
        content: "The previous build completed",
        turnId: "turn-old",
        turnStatus: "completed",
        activityEvents: [{ id: "edit-1", kind: "tool", name: "Edit", state: "done" }],
      },
    ];

    expect(prepareStudioActiveTurnHistory(messages, "turn-new", 123_456)).toEqual([
      ...messages,
      { role: "assistant", content: "", turnId: "turn-new", turnStartedAt: 123_456 },
    ]);
    expect(messages).toHaveLength(2);
  });

  it("keeps a render-only active marker out of durable history until it has content", () => {
    const messages = [
      { role: "user", content: "Build a community intelligence agent" },
      { role: "assistant", content: "", turnId: "turn-current" },
      { role: "assistant", content: "Reading the repository", turnId: "turn-current" },
      { role: "assistant", content: "", turnId: "turn-failed", turnStatus: "failed" },
    ];

    expect(prepareStudioPersistedHistory(messages)).toEqual([messages[0], messages[2], messages[3]]);
  });

  it("persists activity-only assistant turns even before text content arrives", () => {
    const messages = [
      { role: "user", content: "Build a community intelligence agent" },
      {
        role: "assistant",
        content: "",
        turnId: "turn-current",
        activityEvents: [{ id: "edit-1", kind: "tool", name: "Edit", state: "done" }],
        files: [{ path: "app/page.tsx", status: "written" }],
        toolCalls: [{ id: "tool-1", name: "edit_file" }],
      },
    ];

    expect(prepareStudioPersistedHistory(messages)).toEqual(messages);
  });

  it("keeps the active turn's own terminal result", () => {
    const messages = [
      { role: "user", content: "Build a dashboard" },
      { role: "assistant", content: "", turnId: "turn-current", turnStatus: "failed" },
    ];

    expect(prepareStudioActiveTurnHistory(messages, "turn-current")).toEqual(messages);
  });

  it("removes only legacy recovery prompts after a successful build", () => {
    const messages = [
      { role: "user", content: "Build a dashboard" },
      { role: "user", content: "Continue building the app from the original request and start implementation now." },
      { role: "assistant", content: "Internal server error" },
      { role: "assistant", content: "The dashboard is ready" },
    ];

    expect(settleStudioRetryHistory(messages)).toEqual([
      { role: "user", content: "Build a dashboard" },
      { role: "assistant", content: "Internal server error" },
      { role: "assistant", content: "The dashboard is ready" },
    ]);
  });

  it("keeps an earlier balance card as part of the durable attempt history", () => {
    const messages = [
      { role: "user", content: "Inspect package.json" },
      {
        role: "assistant",
        content: "Insufficient balance. Please top up credits to continue this build.",
        problem: { kind: "insufficient-balance" },
      },
    ];

    expect(settleStudioRetryHistory(messages)).toEqual(messages);
  });
});
