import { describe, expect, it, vi } from "vitest";

import { newStudioAgentSessionId, ScopedStudioAgentSessionStore, studioAgentSessionId } from "@/lib/studio-agent-session-store";

describe("studioAgentSessionId", () => {
  it("is a stable, role-specific UUID", () => {
    const first = studioAgentSessionId("runtime_1", "impl");
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(studioAgentSessionId("runtime_1", "impl")).toBe(first);
    expect(studioAgentSessionId("runtime_1", "qa")).not.toBe(first);
  });
});

describe("newStudioAgentSessionId", () => {
  it("creates a fresh UUID for every incomplete SDK attempt", () => {
    const first = newStudioAgentSessionId();
    const second = newStudioAgentSessionId();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
  });
});

describe("ScopedStudioAgentSessionStore", () => {
  it("replaces the SDK cwd project key with the tenant/session scope", async () => {
    const delegate = {
      append: vi.fn().mockResolvedValue(undefined),
      load: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([]),
      listSubkeys: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const store = new ScopedStudioAgentSessionStore(delegate as never, "user_1:runtime_1:impl");

    await store.append({ projectKey: "/service", sessionId: "session_1" }, [{ type: "user", uuid: "entry_1" }]);
    await store.load({ projectKey: "/different-worker", sessionId: "session_1" });

    expect(delegate.append).toHaveBeenCalledWith({ projectKey: "user_1:runtime_1:impl", sessionId: "session_1" }, [{ type: "user", uuid: "entry_1" }]);
    expect(delegate.load).toHaveBeenCalledWith({ projectKey: "user_1:runtime_1:impl", sessionId: "session_1" });
  });
});
