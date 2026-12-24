import "./studio-restore.setup";
import { describe, expect, it } from "vitest";

import { StudioAgentRuntimeError } from "@/lib/studio-agent-runtime";
import { buildStudioFailureSummary, isStudioImplementationTransportInterruption, sanitizeStudioPublicEvent } from "@/modules/app/studio-turn-support";

describe("isStudioImplementationTransportInterruption", () => {
  it("recognizes provider and socket transport exceptions that can occur after durable writes", () => {
    expect(isStudioImplementationTransportInterruption(new Error("2: [unknown] fetch failed"))).toBe(true);
    expect(isStudioImplementationTransportInterruption(new Error("socket hang up during stream"))).toBe(true);
    expect(isStudioImplementationTransportInterruption(new Error("read ECONNRESET"))).toBe(true);
  });

  it("walks nested transport causes", () => {
    const error = new Error("Agent SDK query failed", { cause: new Error("fetch failed") });

    expect(isStudioImplementationTransportInterruption(error)).toBe(true);
  });

  it("does not swallow stable quota, provider, or deterministic verification failures", () => {
    expect(isStudioImplementationTransportInterruption(new StudioAgentRuntimeError("INSUFFICIENT_BALANCE", "top up"))).toBe(false);
    expect(isStudioImplementationTransportInterruption(new StudioAgentRuntimeError("MODEL_PROVIDER_UNAVAILABLE", "retry"))).toBe(false);
    expect(isStudioImplementationTransportInterruption(new Error("TypeScript verification failed"))).toBe(false);
  });
});

describe("buildStudioFailureSummary", () => {
  it("classifies an E2B interruption without exposing internal diagnostics", () => {
    const summary = buildStudioFailureSummary("E2B sandbox exited at internal-host with token=secret", "English");

    expect(summary).toContain("build environment stopped");
    expect(summary).toContain("activity it received");
    expect(summary).not.toContain("internal-host");
    expect(summary).not.toContain("secret");
  });

  it("always provides a localized reason when no terminal diagnostic arrived", () => {
    expect(buildStudioFailureSummary(undefined, "Chinese")).toMatch(/detailed failure reason|activity it received|saved/i);
  });

  it("reports deterministic browser verification before transport wording from a gate timeout", () => {
    const summary = buildStudioFailureSummary(
      "Render verification did not pass before the build deadline. Browser completion gate: locator.click timed out because reset was disabled.",
      "English"
    );

    expect(summary).toContain("interaction and render verification");
    expect(summary).toContain("not marked complete");
    expect(summary).not.toContain("execution connection");
  });

  it("does not misclassify a no-op implementation as a render failure", () => {
    const summary = buildStudioFailureSummary(
      "The implementation produced no current-turn source changes. Do not validate the previous app as this request's result.",
      "English"
    );

    expect(summary).toContain("did not apply the requested source change");
    expect(summary).not.toContain("interaction and render verification");
  });

  it("classifies a coding runtime interruption without inventing a source or render failure", () => {
    const summary = buildStudioFailureSummary("MODEL_RUNTIME_INTERRUPTED: coding runtime ended before the task finished", "English");

    expect(summary).toContain("coding runtime ended");
    expect(summary).toContain("activity history");
    expect(summary).not.toContain("did not apply the requested source change");
    expect(summary).not.toContain("interaction and render verification");
  });
});

describe("sanitizeStudioPublicEvent", () => {
  it("keeps raw provider diagnostics out of the public SSE and Redis payload", () => {
    const event = sanitizeStudioPublicEvent({ error: "provider failed at internal-host with token=secret", turnId: "turn-1" }, "English");

    expect(event).toMatchObject({ error: "STUDIO_RUN_FAILED", turnId: "turn-1" });
    expect(String(event.summary)).not.toMatch(/internal-host|secret/);
  });

  it("projects typed error events to a stable code and safe summary", () => {
    expect(sanitizeStudioPublicEvent({ type: "error", message: "checkpoint db://secret" }, "English")).toMatchObject({
      type: "error",
      code: "STUDIO_RUN_FAILED",
    });
    expect(String(sanitizeStudioPublicEvent({ type: "error", message: "checkpoint db://secret" }, "English").message)).not.toContain("db://secret");
  });

  it("preserves the structured runtime interruption code across the public terminal boundary", () => {
    const event = sanitizeStudioPublicEvent(
      {
        type: "turn_completed",
        terminalStatus: "failed",
        error: "STUDIO_RUNTIME_INTERRUPTED",
        summary: "The coding runtime ended before it could apply this turn's change.",
        durationMs: 45_000,
        fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 2, deletions: 1 }],
      },
      "English"
    );

    expect(event).toMatchObject({
      type: "turn_completed",
      terminalStatus: "failed",
      error: "STUDIO_RUNTIME_INTERRUPTED",
      durationMs: 45_000,
      fileDiff: [{ path: "app/page.tsx", action: "Edited", additions: 2, deletions: 1 }],
    });
    expect(String(event.message)).toContain("coding runtime ended");
  });

  it("preserves public control errors required by billing and provider retry", () => {
    expect(
      sanitizeStudioPublicEvent({ error: "QUOTA_INSUFFICIENT", message: "raw quota diagnostic", billingUrl: "/settings/billing" }, "English")
    ).toMatchObject({
      error: "QUOTA_INSUFFICIENT",
      message: "The model service is out of credit. Your saved work is preserved.",
      billingUrl: "/settings/billing",
    });
    expect(sanitizeStudioPublicEvent({ error: "MODEL_PROVIDER_UNAVAILABLE", message: "provider host failed" }, "English")).toMatchObject({
      error: "MODEL_PROVIDER_UNAVAILABLE",
      message: "AI service is temporarily unavailable. Please retry.",
    });
  });

  it("keeps tool events while removing nested credentials and raw cli diagnostics", () => {
    const toolResult = sanitizeStudioPublicEvent(
      {
        type: "tool_result",
        toolResult: {
          toolUseId: "tool-1",
          name: "Bash",
          isError: true,
          content: "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz' https://internal.example\nAPI_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz",
        },
      },
      "English"
    );
    expect(toolResult).toMatchObject({ type: "tool_result", toolResult: { toolUseId: "tool-1", name: "Bash", isError: true } });
    expect(JSON.stringify(toolResult)).not.toMatch(/abcdefghijklmnopqrstuvwxyz|sk-proj-/);

    expect(
      sanitizeStudioPublicEvent(
        { type: "agent_tool", agentKey: "planner", tool: "cli.error", state: "error", meta: { reason: "provider", message: "host token=secret" } },
        "English"
      )
    ).toMatchObject({
      type: "agent_tool",
      tool: "cli.error",
      meta: { reason: "execution_failed", message: "This build step did not complete. Diagnostic details were retained in server logs." },
    });
  });

  it("replaces legacy stderr payloads without deleting the event", () => {
    expect(sanitizeStudioPublicEvent({ toolError: "stderr token=secret at internal-host" }, "English")).toEqual({
      toolError: "A build command did not complete. Diagnostic details were retained in server logs.",
    });
  });

  it("exposes a safe failed terminal public contract without internal cause", () => {
    const event = sanitizeStudioPublicEvent(
      {
        type: "turn_completed",
        terminalStatus: "failed",
        error: "provider 503 at internal-host with Bearer sk-or-secretsecretsecretsecret",
        diagnosticId: "deadbeef",
        durationMs: 15_200,
        cause: { providerBody: "do not leak" },
      },
      "English"
    );

    expect(event).toMatchObject({
      type: "turn_completed",
      terminalStatus: "failed",
      code: "MODEL_PROVIDER_UNAVAILABLE",
      retryable: true,
      stage: "planning",
      diagnosticId: "deadbeef",
      durationMs: 15_200,
      source: { kind: "none", reason: "missing" },
      preview: "unavailable",
      lifecycleRevision: 0,
    });
    expect(String(event.summary)).toMatch(/AI service connection/);
    expect(event).not.toHaveProperty("cause");
    expect(JSON.stringify(event)).not.toMatch(/internal-host|sk-or-secret|do not leak/);
  });
});
