import { describe, expect, it } from "vitest";

import {
  appendStudioBuildEvent,
  assertStudioBuildEventPayloadSize,
  createMemoryStudioBuildEventStore,
  createMemoryStudioTerminalJournal,
  persistStudioTerminalEvent,
  replayStudioBuildEvents,
} from "@/modules/app/studio-build-event.repository";

describe("studio-build-event.repository", () => {
  it("enforces unique eventId and unique executionId/sequence", async () => {
    const store = createMemoryStudioBuildEventStore();
    const event = {
      eventId: "evt_1",
      executionId: "exec_1",
      sequence: 1,
      type: "turn_completed",
      payload: { summary: "ok" },
      occurredAt: "2026-08-30T00:00:00.000Z",
    };
    await appendStudioBuildEvent(store, event);
    await expect(appendStudioBuildEvent(store, event)).rejects.toThrow(/duplicate eventId/);
    await expect(appendStudioBuildEvent(store, { ...event, eventId: "evt_2" })).rejects.toThrow(/duplicate executionId\/sequence/);
  });

  it("replays independently by executionId and paginates at 200", async () => {
    const store = createMemoryStudioBuildEventStore();
    await appendStudioBuildEvent(store, {
      eventId: "a1",
      executionId: "exec_a",
      sequence: 1,
      type: "progress",
      payload: {},
      occurredAt: "2026-08-30T00:00:00.000Z",
    });
    await appendStudioBuildEvent(store, {
      eventId: "b1",
      executionId: "exec_b",
      sequence: 1,
      type: "progress",
      payload: {},
      occurredAt: "2026-08-30T00:00:01.000Z",
    });
    const page = await replayStudioBuildEvents(store, { executionId: "exec_a", sequence: 0 }, 200);
    expect(page).toHaveLength(1);
    expect(page[0]?.eventId).toBe("a1");
  });

  it("rejects inline payloads larger than 64 KiB", () => {
    expect(() => assertStudioBuildEventPayloadSize({ blob: "x".repeat(65 * 1024) })).toThrow(/artifact reference/);
  });

  it("persists one terminal event before a later replay of the same eventId", async () => {
    const journal = createMemoryStudioTerminalJournal();
    const input = {
      executionId: "studio:bs_1:turn-1",
      buildSessionId: "bs_1",
      eventId: "term_turn-1",
      type: "turn_completed",
      payload: { turnId: "turn-1", terminalStatus: "failed", summary: "This run failed." },
      settlement: { terminalStatus: "failed" },
      settlementRevision: 1,
    };
    await expect(persistStudioTerminalEvent(journal, input)).resolves.toEqual({ alreadySettled: false });
    await expect(persistStudioTerminalEvent(journal, input)).resolves.toEqual({ alreadySettled: true });
    expect(journal.events).toHaveLength(1);
    await expect(persistStudioTerminalEvent(journal, { ...input, eventId: "term_other" })).rejects.toThrow(/already settled/);
  });
});
