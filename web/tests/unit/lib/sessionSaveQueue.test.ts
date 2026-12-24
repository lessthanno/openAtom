import { describe, expect, it, vi } from "vitest";

import { createSessionSaveQueue, mergeStudioSessionHistory, reconcileConflictingSessionSave, compactStudioSessionHistory } from "@/lib/sessionSaveQueue";

describe("createSessionSaveQueue", () => {
  it("serializes saves for one session and advances the returned revision", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const transport = vi
      .fn()
      .mockImplementationOnce(async (_sid, _snapshot, expectedRevision) => {
        await firstGate;
        return { historyRevision: expectedRevision + 1 };
      })
      .mockImplementationOnce(async (_sid, _snapshot, expectedRevision) => ({ historyRevision: expectedRevision + 1 }));
    const queue = createSessionSaveQueue(transport);
    queue.seedRevision("session-1", 7);

    const first = queue.enqueue("session-1", { history: ["first"] });
    const second = queue.enqueue("session-1", { history: ["second"] });

    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    expect(transport.mock.calls[0]?.[2]).toBe(7);
    releaseFirst();
    await expect(first).resolves.toEqual({ historyRevision: 8 });
    await expect(second).resolves.toEqual({ historyRevision: 9 });
    expect(transport.mock.calls[1]?.[2]).toBe(8);
  });

  it("does not serialize different sessions behind each other", async () => {
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const transport = vi.fn(async (sid: string, _snapshot: unknown, expectedRevision: number) => {
      if (sid === "a") await gateA;
      return { historyRevision: expectedRevision + 1 };
    });
    const queue = createSessionSaveQueue(transport);

    const a = queue.enqueue("a", {});
    const b = queue.enqueue("b", {});
    await expect(b).resolves.toEqual({ historyRevision: 1 });
    releaseA();
    await expect(a).resolves.toEqual({ historyRevision: 1 });
  });

  it("never lets a late hydration seed move a session revision backwards", () => {
    const queue = createSessionSaveQueue(vi.fn());
    queue.seedRevision("session-1", 9);
    queue.seedRevision("session-1", 4);

    expect(queue.getRevision("session-1")).toBe(9);
  });

  it("rejects a non-advancing server revision and keeps the known revision", async () => {
    const queue = createSessionSaveQueue(vi.fn().mockResolvedValue({ historyRevision: 3 }));
    queue.seedRevision("session-1", 3);

    await expect(queue.enqueue("session-1", {})).rejects.toThrow("did not advance historyRevision");
    expect(queue.getRevision("session-1")).toBe(3);
  });

  it("continues a session queue after a rejected save has settled", async () => {
    const transport = vi.fn().mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce({ historyRevision: 1 });
    const queue = createSessionSaveQueue(transport);

    const failed = queue.enqueue("session-1", { value: "first" });
    const recovered = queue.enqueue("session-1", { value: "second" });

    await expect(failed).rejects.toThrow("network down");
    await expect(recovered).resolves.toEqual({ historyRevision: 1 });
  });
});

describe("reconcileConflictingSessionSave", () => {
  it("merges and retries after repeated history conflicts", async () => {
    const save = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, conflict: true, actualHistoryRevision: 4 })
      .mockResolvedValueOnce({ ok: false, conflict: true, actualHistoryRevision: 5 })
      .mockResolvedValueOnce({ ok: true, historyRevision: 6 });
    const reload = vi
      .fn()
      .mockResolvedValueOnce({ historyRevision: 4, snapshot: { history: ["remote-4"] } })
      .mockResolvedValueOnce({ historyRevision: 5, snapshot: { history: ["remote-5"] } });
    const merge = vi.fn((remote: { history: string[] }, local: { history: string[] }) => ({
      history: [...remote.history, ...local.history],
    }));

    await expect(
      reconcileConflictingSessionSave({
        expectedHistoryRevision: 3,
        snapshot: { history: ["local"] },
        save,
        reload,
        merge,
        wait: async () => undefined,
      })
    ).resolves.toEqual({ historyRevision: 6 });

    expect(save).toHaveBeenCalledTimes(3);
    expect(save.mock.calls[0]?.[1]).toBe(3);
    expect(save.mock.calls[1]?.[1]).toBe(4);
    expect(save.mock.calls[2]?.[1]).toBe(5);
    expect(save.mock.calls[2]?.[0]).toEqual({ history: ["remote-5", "local"] });
  });

  it("stops after the bounded conflict attempts", async () => {
    const save = vi.fn().mockResolvedValue({ ok: false, conflict: true, actualHistoryRevision: 9 });
    const reload = vi.fn().mockResolvedValue({ historyRevision: 9, snapshot: { history: ["remote"] } });

    await expect(
      reconcileConflictingSessionSave({
        expectedHistoryRevision: 8,
        snapshot: { history: ["local"] },
        maxAttempts: 3,
        save,
        reload,
        merge: (_remote, local) => local,
        wait: async () => undefined,
      })
    ).rejects.toThrow("could not be reconciled");
    expect(save).toHaveBeenCalledTimes(3);
  });
});

describe("mergeStudioSessionHistory", () => {
  it("preserves a server terminal turn while merging richer local SSE activity", () => {
    const remote = [
      { role: "user" as const, content: "Build it" },
      { role: "assistant" as const, content: "Done", turnId: "turn-1", turnStatus: "completed" as const, files: [{ action: "Edited", path: "app/page.tsx" }] },
    ];
    const local = [
      { role: "user" as const, content: "Build it" },
      {
        role: "assistant" as const,
        content: "",
        turnId: "turn-1",
        activityEvents: [{ id: "tool-1", kind: "tool" as const, name: "Bash", state: "done" as const }],
      },
    ];

    expect(mergeStudioSessionHistory(remote, local)[1]).toMatchObject({
      turnStatus: "completed",
      files: [{ path: "app/page.tsx" }],
      activityEvents: [{ id: "tool-1" }],
    });
  });

  it("never drops server-only or local-only turns during a conflict", () => {
    const merged = mergeStudioSessionHistory([{ role: "user", content: "from another tab" }], [{ role: "user", content: "from this tab" }]);
    expect(merged.map((message) => message.content)).toEqual(["from another tab", "from this tab"]);
  });

  it("merges an unowned turn anchor with implementation metadata for the same turn", () => {
    const merged = mergeStudioSessionHistory(
      [{ role: "assistant", content: "", turnId: "turn-2", activityEvents: [{ id: "read", kind: "tool", name: "Read", state: "done" }] }],
      [
        {
          role: "assistant",
          content: "ETH pricing is ready.",
          turnId: "turn-2",
          turnStatus: "completed",
          agent: { key: "impl", name: "Atoms", role: "Studio", initial: "X", color: "#0BF0A6" },
        },
      ]
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      turnId: "turn-2",
      turnStatus: "completed",
      content: "ETH pricing is ready.",
      agent: { key: "impl" },
      activityEvents: [{ id: "read" }],
    });
  });

  it("never lets a failed terminal overwrite the turn's ordered SSE history", () => {
    const remote = [
      { role: "user" as const, content: "Add ETH and SOL" },
      {
        role: "assistant" as const,
        content: "",
        turnId: "turn-failed",
        turnStatus: "failed" as const,
        problem: { kind: "studio-error" as const, title: "Build interrupted", message: "The build environment stopped." },
        files: [{ action: "Edited", path: "app/page.tsx" }],
      },
    ];
    const local = [
      { role: "user" as const, content: "Add ETH and SOL" },
      {
        role: "assistant" as const,
        content: "Inspecting and editing the existing page.",
        turnId: "turn-failed",
        activityEvents: [
          { id: "read", kind: "tool" as const, name: "Read", state: "done" as const },
          { id: "edit", kind: "tool" as const, name: "Edit", state: "error" as const },
        ],
      },
    ];

    expect(mergeStudioSessionHistory(remote, local)[1]).toMatchObject({
      turnStatus: "failed",
      content: "Inspecting and editing the existing page.",
      activityEvents: [{ id: "read" }, { id: "edit" }],
      files: [{ path: "app/page.tsx" }],
      problem: { title: "Build interrupted" },
    });
  });

  it("keeps a completed terminal summary over a longer in-flight transcript", () => {
    const merged = mergeStudioSessionHistory(
      [
        {
          role: "assistant",
          content: "ETH pricing is ready.",
          turnId: "turn-completed",
          turnStatus: "completed",
          contentFinalized: true,
        },
      ],
      [
        {
          role: "assistant",
          content: "Inspecting the current implementation and preparing a much longer intermediate explanation that is not the final answer.",
          turnId: "turn-completed",
          activityEvents: [{ id: "read", kind: "tool", name: "Read", state: "done" }],
        },
      ]
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      turnId: "turn-completed",
      turnStatus: "completed",
      contentFinalized: true,
      content: "ETH pricing is ready.",
      activityEvents: [{ id: "read" }],
    });
  });

  it("keeps the team leader and engineer as separate owners in one turn", () => {
    const merged = mergeStudioSessionHistory(
      [
        { role: "user", content: "做一个待办", turnId: "turn-plan" },
        {
          role: "assistant",
          content: "Plan confirmed.",
          turnId: "turn-plan",
          agent: { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#1C1917" },
          planDraft: { summary: "Build a todo app.", status: "approved" },
        },
      ],
      [
        { role: "user", content: "做一个待办", turnId: "turn-plan" },
        {
          role: "assistant",
          content: "Plan confirmed.",
          turnId: "turn-plan",
          agent: { key: "lead", name: "Mike", role: "Team lead", initial: "M", color: "#1C1917" },
          planDraft: { summary: "Build a todo app.", status: "approved" },
        },
        {
          role: "assistant",
          content: "Starting implementation of the todo app.",
          turnId: "turn-plan",
          agent: { key: "impl", name: "Alex", role: "Engineer", initial: "A", color: "#F59E0B" },
        },
      ]
    );

    expect(merged).toHaveLength(3);
    expect(merged[1]).toMatchObject({ agent: { key: "lead" }, planDraft: { status: "approved" } });
    expect(merged[2]).toMatchObject({ agent: { key: "impl" }, content: "Starting implementation of the todo app." });
  });

  it("compacts legacy duplicate assistant owners for one turn", () => {
    const merged = mergeStudioSessionHistory(
      [
        { role: "assistant", content: "", turnId: "turn-duplicate", activityEvents: [{ id: "read", kind: "tool", name: "Read", state: "done" }] },
        {
          role: "assistant",
          content: "The update is complete.",
          turnId: "turn-duplicate",
          turnStatus: "completed",
          contentFinalized: true,
          files: [{ action: "Edited", path: "app/page.tsx" }],
        },
      ],
      []
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      turnId: "turn-duplicate",
      turnStatus: "completed",
      content: "The update is complete.",
      activityEvents: [{ id: "read" }],
      files: [{ path: "app/page.tsx" }],
    });
  });

  it("lets a local terminal empty file projection clear stale remote files", () => {
    const merged = mergeStudioSessionHistory(
      [
        {
          role: "assistant",
          content: "Editing app/page.tsx",
          turnId: "turn-empty-local",
          files: [{ action: "Edited", path: "app/page.tsx" }],
        },
      ],
      [
        {
          role: "assistant",
          content: "No files changed.",
          turnId: "turn-empty-local",
          turnStatus: "completed",
          contentFinalized: true,
          files: [],
        },
      ]
    );

    expect(merged[0]?.files).toEqual([]);
  });

  it("keeps a remote terminal empty file projection over stale local files", () => {
    const merged = mergeStudioSessionHistory(
      [
        {
          role: "assistant",
          content: "No files changed.",
          turnId: "turn-empty-remote",
          turnStatus: "failed",
          files: [],
        },
      ],
      [
        {
          role: "assistant",
          content: "Editing app/page.tsx",
          turnId: "turn-empty-remote",
          files: [{ action: "Edited", path: "app/page.tsx" }],
        },
      ]
    );

    expect(merged[0]?.files).toEqual([]);
  });
});

describe("compactStudioSessionHistory", () => {
  it("keeps turn duration while truncating bulky tool dumps", () => {
    const htmlDump = `<html>${"x".repeat(20_000)}</html>`;
    const compacted = compactStudioSessionHistory(
      [
        {
          role: "assistant",
          content: "ok",
          turnStatus: "failed",
          turnStartedAt: 1_000,
          thinkingDurationMs: 44_000,
          toolCalls: [{ id: "tool-1", name: "Bash", state: "done", meta: { text: htmlDump, output: htmlDump, summary: "/tmp/page.html" } }],
          activityEvents: [{ id: "tool:tool-1", kind: "tool", name: "Bash", state: "done", meta: { text: htmlDump } }],
        },
      ],
      50_000
    );

    expect(compacted[0]?.thinkingDurationMs).toBe(44_000);
    expect(compacted[0]?.turnStatus).toBe("failed");
    expect(String(compacted[0]?.toolCalls?.[0]?.meta?.text)).toHaveLength(4_000);
    const activity = compacted[0]?.activityEvents?.[0];
    expect(activity?.kind === "tool" ? String(activity.meta?.text) : "").toHaveLength(4_000);
  });

  it("seals duration from turnStartedAt when a failed turn omitted thinkingDurationMs", () => {
    const compacted = compactStudioSessionHistory(
      [
        {
          role: "assistant",
          content: "",
          turnStatus: "failed",
          turnStartedAt: 10_000,
        },
      ],
      54_000
    );

    expect(compacted[0]?.thinkingDurationMs).toBe(44_000);
  });
});
