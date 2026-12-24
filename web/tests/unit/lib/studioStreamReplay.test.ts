import { describe, expect, it } from "vitest";

import { appendStudioStreamChunk, isSupersededReplayTerminal, shouldResetStudioStreamReconnect } from "@/lib/studioStreamReplay";

describe("isSupersededReplayTerminal", () => {
  it("ignores an old terminal event when newer replay events exist", () => {
    expect(isSupersededReplayTerminal({ terminal: true, isReplay: true, eventId: 12, replayThroughId: 48 })).toBe(true);
  });

  it("keeps the latest replay terminal actionable", () => {
    expect(isSupersededReplayTerminal({ terminal: true, isReplay: true, eventId: 48, replayThroughId: 48 })).toBe(false);
  });

  it("keeps live terminal events actionable", () => {
    expect(isSupersededReplayTerminal({ terminal: true, isReplay: false, eventId: 49, replayThroughId: 48 })).toBe(false);
  });

  it("continues a partially persisted message during replay", () => {
    expect(appendStudioStreamChunk("First step. ", "Second step.", true)).toBe("First step. Second step.");
  });

  it("does not duplicate a chunk that was already persisted", () => {
    expect(appendStudioStreamChunk("First step. Second step.", "First step. ", true)).toBe("First step. Second step.");
  });

  it("always appends live chunks", () => {
    expect(appendStudioStreamChunk("Done. ", "Done. ", false)).toBe("Done. Done. ");
  });

  it("separates completed narration sentences", () => {
    expect(appendStudioStreamChunk("Confirming the scope first.", "You skipped the clarification questions.", false)).toBe(
      "Confirming the scope first.\n\nYou skipped the clarification questions."
    );
  });

  it("does not mistake reconnect handshakes or replayed history for a recovered stream", () => {
    expect(shouldResetStudioStreamReconnect({ eventType: "stream_opened", isReplay: false })).toBe(false);
    expect(shouldResetStudioStreamReconnect({ eventType: "turn_active", isReplay: false })).toBe(false);
    expect(shouldResetStudioStreamReconnect({ eventType: "tool_use", isReplay: true })).toBe(false);
  });

  it("resets the failure budget only after new live runtime progress", () => {
    expect(shouldResetStudioStreamReconnect({ eventType: "tool_use", isReplay: false })).toBe(true);
    expect(shouldResetStudioStreamReconnect({ eventType: undefined, isReplay: false })).toBe(true);
  });
});
