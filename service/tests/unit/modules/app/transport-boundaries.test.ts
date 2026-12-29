import "./studio-restore.setup";
import { describe, expect, it } from "vitest";
import { throwStableSdkFailure } from "@/lib/agent-sdk/result";
import { StudioAgentRuntimeError } from "@/lib/studio-agent-runtime";
import { canUseApprovedBrief } from "@/modules/app/turn/plan-build";
import { isStudioImplementationTransportInterruption as canResume } from "@/modules/app/turn/implementation-policy";

function failure(detail: string, error?: unknown) {
  try { throwStableSdkFailure(detail, true, error); } catch (e) { return e; }
  throw new Error("Expected a stable SDK failure");
}

describe("transport boundaries", () => {
  it("preserves the provider code while allowing confirmed 503 recovery", () => {
    const e = failure("API Error: 503 LLM gateway request failed");
    expect(e).toMatchObject({ name: "StudioAgentRuntimeError", code: "MODEL_PROVIDER_UNAVAILABLE" });
    expect(canResume(e)).toBe(true);
  });
  it.each(["unknown SDK failure", "403", "rate_limit_error", "fetch failed 429", "API Error: 502 invalid API key", "503 no credits", "quota", "tool_error"])("does not replay %s", (message) => {
    expect(canResume(failure(message))).toBe(false);
    expect(canUseApprovedBrief("generic", message)).toBe(false);
  });
  it.each([401,402,403,429])("honors structured HTTP %d despite a dropped socket", (status) => {
    const e = Object.assign(new Error("socket hang up"), { status });
    expect(canResume(e)).toBe(false);
    expect(canResume(failure(e.message, e))).toBe(false);
    expect(canResume({ message: "fetch failed", cause: e })).toBe(false);
  });
  it("does not replay a dropped socket after a provider generation receipt", () => {
    const recorded = Object.assign(new Error("socket hang up"), { generationStarted: true });
    expect(canResume(recorded)).toBe(false);
    expect(canResume(new Error("fetch failed", { cause: recorded }))).toBe(false);
    expect(canResume(failure("API Error: 503", recorded))).toBe(false);
  });
  it("does not infer retryability from the public code", () => {
    expect(canResume(new StudioAgentRuntimeError("MODEL_RUNTIME_INTERRUPTED", "unknown"))).toBe(false);
  });
  it("does not bypass an unsupported planner reason", () => {
    expect(canUseApprovedBrief("tool", "503")).toBe(false);
    expect(canUseApprovedBrief("protocol", "fetch failed")).toBe(false);
    expect(canUseApprovedBrief("generic", "socket hang up")).toBe(true);
  });
});
