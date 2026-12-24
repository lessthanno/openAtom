import { describe, expect, it } from "vitest";

import { classifyStudioSessionLoad } from "@/lib/studioSessionLoad";

describe("classifyStudioSessionLoad", () => {
  it("treats only a real not-found response as missing", () => {
    expect(classifyStudioSessionLoad(404, {})).toEqual({ kind: "missing" });
    expect(classifyStudioSessionLoad(200, { session: null })).toEqual({ kind: "missing" });
  });

  it("keeps authentication and authorization failures distinct", () => {
    expect(classifyStudioSessionLoad(401, {})).toEqual({ kind: "unauthorized" });
    expect(classifyStudioSessionLoad(403, {})).toEqual({ kind: "forbidden" });
  });

  it("never disguises server or rate-limit failures as a missing Agent", () => {
    expect(classifyStudioSessionLoad(429, {})).toEqual({ kind: "error", status: 429, reason: "http" });
    expect(classifyStudioSessionLoad(500, {})).toEqual({ kind: "error", status: 500, reason: "http" });
    expect(classifyStudioSessionLoad(503, {})).toEqual({ kind: "error", status: 503, reason: "http" });
  });

  it("reports a malformed successful response as an upstream failure", () => {
    expect(classifyStudioSessionLoad(200, null)).toEqual({ kind: "error", status: 502, reason: "invalid-response" });
    expect(classifyStudioSessionLoad(200, {})).toEqual({ kind: "error", status: 502, reason: "invalid-response" });
    expect(classifyStudioSessionLoad(200, { session: "invalid" })).toEqual({ kind: "error", status: 502, reason: "invalid-response" });
  });

  it("returns a valid session payload", () => {
    expect(classifyStudioSessionLoad(200, { session: { id: "session-1" } })).toEqual({ kind: "ok", session: { id: "session-1" } });
  });
});
