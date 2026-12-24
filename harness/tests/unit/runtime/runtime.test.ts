import { describe, expect, it } from "vitest";

import type { RunEvent } from "@/llm/claude-cli";
import { createRuntimeState, query, type AgentRuntimeRunner, type AgentRuntimeState } from "@/runtime/runtime";

function makeRunner(events: RunEvent[]): AgentRuntimeRunner {
  return async function* (_userPrompt, _systemPrompt) {
    for (const event of events) yield event;
  };
}

describe("createRuntimeState", () => {
  it("returns a fresh defaulted state when given no seed", () => {
    const state = createRuntimeState();
    expect(state.messages).toEqual([]);
    expect(state.queryMode).toBeNull();
    expect(state.contextWindow).toBeNull();
    expect(state.summary).toBeNull();
    expect(state.activePersona).toBeNull();
    expect(state.pendingQuestion).toBeNull();
    expect(state.toolArtifacts).toEqual([]);
  });

  it("deep-clones messages / toolArtifacts so seed mutations don't leak", () => {
    const seed: Partial<AgentRuntimeState> = {
      messages: [{ role: "user", content: "hi" }],
      toolArtifacts: [{ agentKey: "planner", toolName: "fetch", state: "done" }],
      contextWindow: { plannerIntent: "test" },
    };
    const state = createRuntimeState(seed);
    // mutate seed's arrays — clone should not be affected
    seed.messages!.push({ role: "assistant", content: "leaked" });
    seed.toolArtifacts!.push({
      agentKey: "x",
      toolName: "y",
      state: "running",
    });
    expect(state.messages).toHaveLength(1);
    expect(state.toolArtifacts).toHaveLength(1);
    expect(state.contextWindow?.plannerIntent).toBe("test");
  });
});

describe("query", () => {
  it("yields runner events through and returns concatenated token text", async () => {
    const runner = makeRunner([
      { kind: "boot", text: "starting" },
      { kind: "token", text: "Hello " },
      { kind: "token", text: "world" },
    ]);

    const gen = query({
      userMessage: "hi",
      systemPrompt: "be terse",
      runner,
      mode: "query",
    });

    const yielded: RunEvent[] = [];
    let result: { text: string; state: AgentRuntimeState } | null = null;
    while (true) {
      const step = await gen.next();
      if (step.done) {
        result = step.value;
        break;
      }
      yielded.push(step.value);
    }

    expect(yielded.map((e) => e.kind)).toEqual(["boot", "token", "token"]);
    expect(result?.text).toBe("Hello world");
    expect(result?.state.messages).toHaveLength(2);
    expect(result?.state.messages[0]?.role).toBe("user");
    expect(result?.state.messages[1]?.role).toBe("assistant");
    expect(result?.state.messages[1]?.content).toBe("Hello world");
  });

  it("upserts a single tool artifact across tool_start + tool_end", async () => {
    const runner = makeRunner([
      {
        kind: "tool_start",
        id: "tool-1",
        name: "fetch",
        summary: "fetching",
      },
      {
        kind: "tool_end",
        id: "tool-1",
        name: "fetch",
        isError: false,
        resultText: "ok",
      },
      { kind: "token", text: "done" },
    ]);

    const gen = query({
      userMessage: "fetch and tell me",
      systemPrompt: "use tools",
      runner,
      mode: "query",
      agent: { key: "planner", name: "X", role: "Planner" },
    });

    let result: { text: string; state: AgentRuntimeState } | null = null;
    while (true) {
      const step = await gen.next();
      if (step.done) {
        result = step.value;
        break;
      }
    }

    expect(result?.state.toolArtifacts).toHaveLength(1);
    expect(result?.state.toolArtifacts[0]?.state).toBe("done");
    expect(result?.state.toolArtifacts[0]?.text).toBe("ok");
    expect(result?.state.activePersona?.key).toBe("planner");
  });

  it("records the lastUserMessage in the contextWindow", async () => {
    const runner = makeRunner([{ kind: "token", text: "ok" }]);

    const gen = query({
      userMessage: "remember me",
      systemPrompt: "sys",
      runner,
    });

    let result: { text: string; state: AgentRuntimeState } | null = null;
    while (true) {
      const step = await gen.next();
      if (step.done) {
        result = step.value;
        break;
      }
    }

    expect(result?.state.contextWindow?.lastUserMessage).toBe("remember me");
    expect(result?.state.summary).toBe("ok");
  });
});
