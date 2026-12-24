import { describe, expect, it, vi } from "vitest";
import {
  extractJsonObject,
  fallbackStudioPlanQuestions,
  parseStudioPlanDraftText,
  parseStudioPlanQuestions,
  runStudioPlanGate,
  STUDIO_PLAN_SKIP_KEY,
} from "@/modules/app/studio-plan-gate";
import type { AppRuntimeEnv } from "@/lib/app-runtime";

const env = {
  ANTHROPIC_AUTH_TOKEN: "test",
  ANTHROPIC_BASE_URL: "https://example.test",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "test-model",
} as AppRuntimeEnv;

describe("studio plan gate", () => {
  it("parses fenced planner JSON and falls back when questions are incomplete", () => {
    expect(extractJsonObject('```json\n{"intro":"Confirm first","questions":[]}\n```')).toEqual({ intro: "Confirm first", questions: [] });
    const fallback = fallbackStudioPlanQuestions("做一个待办", "Chinese");
    expect(parseStudioPlanQuestions({ intro: "x", questions: [{ id: "a", q: "only one", type: "text" }] }, fallback).questions).toHaveLength(3);
    expect(parseStudioPlanDraftText("Build a todo app that can add tasks, and ship a previewable first version.", { summary: "fallback", brief: "fallback" }).summary).toContain(
      "todo app"
    );
  });

  it("skips clarification, waits for approval, and returns the approved brief", async () => {
    const events: Array<Record<string, unknown>> = [];
    const waits: string[] = [];
    const generate = vi
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          intro: "Confirm the scope first.",
          questions: [
            { id: "scope", q: "How complete should this be?", type: "choice", options: ["Core", "Standard"] },
            { id: "audience", q: "Who is this for?", type: "text" },
          ],
        })
      )
      .mockResolvedValueOnce(JSON.stringify({ summary: "Build a standard todo app.", brief: "Implement creating and completing todos." }));

    const result = await runStudioPlanGate({
      message: "做一个待办",
      language: "Chinese",
      env,
      generate,
      createRequestId: (() => {
        let count = 0;
        return () => `req_${++count}`;
      })(),
      emit: {
        agentEnter: (agent, mission) => events.push({ type: "agent_enter", agent, mission }),
        agentSpeak: (agentKey, content) => events.push({ type: "agent_speak", agentKey, content }),
        agentQuestion: (agentKey, questions, requestId) => events.push({ type: "agent_question", agentKey, questions, requestId }),
        agentDone: (agentKey, summary) => events.push({ type: "agent_done", agentKey, summary }),
        raw: (event) => events.push(event),
      },
      waitForAnswers: async (requestId) => {
        waits.push(requestId);
        if (requestId === "req_1") return { [STUDIO_PLAN_SKIP_KEY]: "true" };
        return { __plan_action: "approve" };
      },
    });

    expect(generate.mock.calls[1][0].system).toContain("Hono API with server-side PGlite");
    expect(generate.mock.calls[1][0].system).toContain("never browser storage or IndexedDB");
    expect(waits).toEqual(["req_1", "req_2"]);
    expect(result.skipped).toBe(true);
    expect(result.brief).toContain("todo");
    expect(events.some((event) => event.type === "agent_question")).toBe(true);
    expect(events.some((event) => event.type === "plan" && (event.plan as { status?: string }).status === "awaiting_approval")).toBe(true);
    expect(events.some((event) => event.type === "agent_speak" && String(event.content).includes("@Alex"))).toBe(true);
    expect(events.some((event) => event.type === "agent_speak" && String(event.content).includes("Implement creating"))).toBe(false);
  });
});

describe("retry after interrupted clarification", () => {
  function retryInput() {
    const emit = { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn(), agentDone: vi.fn(), raw: vi.fn() };
    return {
      message: "Build a log", language: "English" as const, env, emit,
      planningRetry: { skipped: false, pairs: [{ question: "Who is it for?", answer: "Choir directors" }] },
      generate: vi.fn().mockResolvedValue(JSON.stringify({ summary: "Build a choir log.", brief: "Track rehearsals." })),
      createRequestId: () => "new-plan",
    };
  }

  it("reuses the answers and requires a fresh plan decision before handoff", async () => {
    const input = retryInput();
    const waitForAnswers = vi.fn(async (id: string) => {
      expect(id).toBe("new-plan");
      expect(input.emit.raw).toHaveBeenCalledWith(expect.objectContaining({ plan: expect.objectContaining({ status: "awaiting_approval" }) }));
      expect(input.emit.agentDone).not.toHaveBeenCalled();
      return { __plan_action: "approve" };
    });
    await runStudioPlanGate({ ...input, waitForAnswers });
    expect(input.generate.mock.calls[0][0].user).toContain("Who is it for? Choir directors");
    expect(input.emit.agentQuestion).not.toHaveBeenCalled();
    expect(waitForAnswers).toHaveBeenCalledTimes(1);
    expect(input.emit.agentDone).toHaveBeenCalledTimes(1);
  });

  it.each(["", "revise"])("never treats %j as approval", async (action) => {
    const input = retryInput();
    await expect(runStudioPlanGate({ ...input, waitForAnswers: async () => ({ __plan_action: action }) })).rejects.toThrow(/approv/);
    expect(input.emit.agentDone).not.toHaveBeenCalled();
  });
});
