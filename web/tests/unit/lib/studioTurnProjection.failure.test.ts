import { describe, expect, it } from "vitest";
import {
  reconcileStudioTerminalHistory,
  projectStudioTurnCompletion,
  hasStudioProjectedSourceWrite,
  resolveTerminalStatus,
  shouldHandleStudioEventAsTransportError,
} from "@/lib/studioTurnProjection";

describe("StudioTurnProjection", () => {
  it("preserves a failed turn, retry and edited files through reload", () => {
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "Updated the page palette.",
        files: [{ action: "Edited", path: "app/page.tsx", additions: 63, deletions: 33 }],
        activityEvents: [{ id: "edit-1", kind: "tool", name: "Edit", state: "done" }],
      },
      {
        status: "failed",
        error: "Studio completion verification failed.",
        durationMs: 334_000,
      }
    );

    expect(failed.turnStatus).toBe("failed");
    expect(failed.problem).toMatchObject({ action: "retry-turn", code: "STUDIO_VERIFICATION_FAILED" });
    expect(failed.files).toEqual([{ action: "Edited", path: "app/page.tsx", additions: 63, deletions: 33 }]);
    expect(reconcileStudioTerminalHistory([failed])).toEqual([failed]);
    expect(hasStudioProjectedSourceWrite({ files: [{ path: "app/page.tsx" }] })).toBe(true);
  });

  it("keeps honest Failed when the turn wrote no source", () => {
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "The main heading is already Hello",
        activityEvents: [{ id: "read-1", kind: "tool", name: "Read", state: "done", meta: { summary: "app/page.tsx" } }],
      },
      {
        status: "failed",
        error: "The implementation produced no current-turn source changes.",
        language: "zh",
      }
    );

    expect(failed.turnStatus).toBe("failed");
    expect(resolveTerminalStatus("completed", "STUDIO_RUN_FAILED")).toBe("failed");
    expect(resolveTerminalStatus("cancelled", "stopped")).toBe("cancelled");
  });

  it("keeps verification failures after a write and redacts private details", () => {
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "checkpoint FAILED: database gate failed at postgres://internal-host",
        files: [{ action: "Edited", path: "app/page.tsx" }],
        activityEvents: [{ id: "tool-1", kind: "tool", name: "Bash", state: "running" }],
        toolCalls: [{ id: "tool-1", name: "Bash", state: "running" }],
      },
      { durationMs: 660_000, error: "checkpoint FAILED: database gate failed at postgres://internal-host" }
    );

    expect(failed.contentFinalized).toBe(true);
    expect(failed.turnStatus).toBe("failed");
    expect(failed.problem).toMatchObject({ action: "retry-turn", code: "STUDIO_VERIFICATION_FAILED" });
    expect(JSON.stringify(failed)).not.toContain("postgres://");
    expect(failed.activityEvents?.[0]).toMatchObject({ state: "error" });
    expect(failed.toolCalls?.[0]).toMatchObject({ state: "error" });
    expect(failed.thinkingDurationMs).toBe(660_000);
  });

  it("does not let an authoritative failed status paint a completion gate as Build interrupted", () => {
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "Implementation activity remains visible.",
        activityEvents: [{ id: "tool-1", kind: "tool", name: "Bash", state: "running" }],
        toolCalls: [{ id: "tool-1", name: "Bash", state: "running" }],
      },
      {
        status: "failed",
        error: "Studio completion verification failed.",
        language: "zh",
      }
    );

    expect(failed.turnStatus).toBe("failed");
    expect(failed.problem).toMatchObject({
      kind: "studio-error",
      title: "Verification found issues",
    });
    expect(JSON.stringify(failed)).not.toContain("Build interrupted");
    expect(failed.activityEvents?.[0]).toMatchObject({ state: "error" });
    expect(failed.toolCalls?.[0]).toMatchObject({ state: "error" });
  });

  it("adds a safe failure summary when the terminal boundary has no diagnostic", () => {
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "I inspected the existing page and started the requested update.",
        activityEvents: [{ id: "text-1", kind: "text", content: "Inspecting the existing page" }],
      },
      { status: "failed", durationMs: 27_000 }
    );

    expect(failed).toMatchObject({
      turnStatus: "failed",
      content: "I inspected the existing page and started the requested update.",
      thinkingDurationMs: 27_000,
      problem: {
        kind: "studio-error",
        title: "Build interrupted",
      },
    });
    expect(failed.problem?.message).toMatch(/preserved|detailed failure reason/i);
    expect(failed.activityEvents).toEqual([{ id: "text-1", kind: "text", content: "Inspecting the existing page" }]);
  });

  it("seals elapsed time from turnStartedAt when the terminal event omitted durationMs", () => {
    const startedAt = Date.now() - 44_000;
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "",
        turnStartedAt: startedAt,
      },
      { status: "failed", error: "Studio completion verification failed." }
    );

    expect(failed.thinkingDurationMs).toBeGreaterThanOrEqual(44_000);
    expect(failed.thinkingDurationMs).toBeLessThan(49_000);
  });

  it("uses the authoritative safe failure summary without exposing raw diagnostics", () => {
    const failed = projectStudioTurnCompletion(
      {
        role: "assistant",
        content: "The implementation stream remains durable.",
        activityEvents: [{ id: "tool-1", kind: "tool", name: "Read", state: "done" }],
      },
      {
        status: "failed",
        error: "E2B sandbox exited with token=super-secret at internal-host:3000",
        summary: "The build environment stopped before the update could finish. Your activity and saved work are preserved.",
        diagnosticId: "a1b2c3d4",
      }
    );

    expect(failed.problem?.message).toBe("The build environment stopped before the update could finish. Your activity and saved work are preserved.");
    expect(failed.problem?.diagnosticId).toBe("a1b2c3d4");
    expect(JSON.stringify(failed)).not.toContain("super-secret");
    expect(JSON.stringify(failed)).not.toContain("internal-host");
    expect(failed.activityEvents).toHaveLength(1);
  });

  it("routes turn_completed errors through the terminal projection instead of the transport error shortcut", () => {
    expect(shouldHandleStudioEventAsTransportError({ type: "tool_result", error: "tool failed" })).toBe(false);
    expect(shouldHandleStudioEventAsTransportError({ type: "tool_result", error: "CoinGecko API error: 429" })).toBe(false);
    expect(shouldHandleStudioEventAsTransportError({ type: "agent_tool", error: "sandbox command failed" })).toBe(false);
    expect(shouldHandleStudioEventAsTransportError({ error: "QUOTA_INSUFFICIENT" })).toBe(true);
    expect(shouldHandleStudioEventAsTransportError({ error: "MODEL_PROVIDER_UNAVAILABLE" })).toBe(true);
    expect(shouldHandleStudioEventAsTransportError({ type: "error", error: "Studio completion verification failed." })).toBe(false);
    expect(shouldHandleStudioEventAsTransportError({ type: "turn_completed", error: "turn failed" })).toBe(false);
    expect(shouldHandleStudioEventAsTransportError({ type: "turn_completed" })).toBe(false);
  });
});
