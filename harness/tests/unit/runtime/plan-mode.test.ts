import { afterEach, describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { planMode, type PlanModeLlmClient } from "@/runtime/plan-mode";

async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

const baseReq = {
  input: "build me a todo app",
  buildType: "app" as const,
  hasGithubUrl: false,
};

function mockMessage(content: Anthropic.Messages.ContentBlock[]): Anthropic.Messages.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test",
    content,
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: null,
      service_tier: null,
      cache_creation: null,
    },
    container: null,
  } as unknown as Anthropic.Messages.Message;
}

function textBlock(text: string): Anthropic.Messages.ContentBlock {
  return { type: "text", text, citations: null } as unknown as Anthropic.Messages.ContentBlock;
}

function toolUseBlock(name: string, input: unknown, id = `tu_${name}`): Anthropic.Messages.ContentBlock {
  return { type: "tool_use", id, name, input } as unknown as Anthropic.Messages.ContentBlock;
}

describe("planMode LLM-driven loop", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses the current instruction for every decision round, including after an English choice value", async () => {
    const create = vi
      .fn<PlanModeLlmClient["create"]>()
      .mockResolvedValueOnce(
        mockMessage([
          toolUseBlock("emit_decision", {
            decision: { type: "choose", id: "style", prompt: "请选择样式", options: [{ value: "plain", label: "简洁" }], multi: false },
          }),
        ])
      )
      .mockResolvedValueOnce(mockMessage([toolUseBlock("finish", {})]));
    const events = await collect(
      planMode(
        { ...baseReq, input: "Approved implementation brief", rawInput: "帮我做个英文网站" },
        { llmClient: { create }, awaitAnswer: async () => "plain" }
      )
    );
    expect(create).toHaveBeenCalledTimes(2);
    for (const [request] of create.mock.calls) {
      expect(request.system).toContain("Respond to the user in Chinese");
      expect(request.system).toContain("prompt, placeholder, label");
    }
    expect(events[0]).toMatchObject({ type: "agent_decision", decision: { options: [{ value: "plain", label: "简洁" }] } });
    expect(events[1]).toMatchObject({ type: "agent_done", summary: "计划已确认。" });
  });

  it("uses a localized safe planning error for a Chinese request", async () => {
    const create = vi.fn().mockRejectedValue(new Error("internal connection error"));
    const events = await collect(planMode({ ...baseReq, input: "继续" }, { llmClient: { create } }));
    expect(events).toEqual([{ type: "error", message: "规划时未能收到模型回复，请稍后重试。" }]);
  });

  it("does not start a model request when the turn is already cancelled", async () => {
    const create = vi.fn<PlanModeLlmClient["create"]>();

    const events = await collect(
      planMode(baseReq, {
        llmClient: { create },
        isCancellationRequested: async () => true,
      })
    );

    expect(events).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it("aborts and leaves an in-flight model request when cancellation arrives", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    let requestSignal: AbortSignal | undefined;
    let requestMaxRetries: number | undefined;
    const create = vi.fn<PlanModeLlmClient["create"]>().mockImplementation(
      (_params, requestOptions) =>
        new Promise((_resolve, reject) => {
          requestSignal = requestOptions?.signal;
          requestMaxRetries = requestOptions?.maxRetries;
          requestSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        })
    );
    const executeTool = vi.fn().mockResolvedValue({ result: "written" });

    const result = collect(
      planMode(baseReq, {
        llmClient: { create },
        executeTool,
        isCancellationRequested: async () => cancelled,
      })
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(create).toHaveBeenCalledTimes(1);
    cancelled = true;
    await vi.advanceTimersByTimeAsync(250);

    await expect(result).resolves.toEqual([]);
    expect(requestSignal?.aborted).toBe(true);
    expect(requestMaxRetries).toBe(0);
    expect(executeTool).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("stops between tool executions when cancellation arrives during the first tool", async () => {
    let cancelled = false;
    const create = vi
      .fn<PlanModeLlmClient["create"]>()
      .mockResolvedValueOnce(
        mockMessage([
          toolUseBlock("write_file", { path: "app/page.tsx", content: "export default function Page() {}" }, "tu_write"),
          toolUseBlock("run_bash", { command: "pnpm test" }, "tu_bash"),
        ])
      )
      .mockResolvedValueOnce(mockMessage([toolUseBlock("finish", { summary: "must not run" })]));
    const executeTool = vi.fn().mockImplementation(async () => {
      cancelled = true;
      return { result: "first tool finished" };
    });

    await collect(
      planMode(baseReq, {
        llmClient: { create },
        executeTool,
        isCancellationRequested: async () => cancelled,
      })
    );

    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledWith("write_file", expect.any(Object));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("emit_decision → awaitAnswer → tool_result → finish", async () => {
    const create = vi
      .fn<PlanModeLlmClient["create"]>()
      .mockResolvedValueOnce(
        mockMessage([
          textBlock("Let me ask one orientation question."),
          toolUseBlock("emit_decision", {
            decision: {
              type: "choose",
              id: "d_a1",
              prompt: "How should we approach this build?",
              options: [
                { value: "spec-first", label: "Spec then build" },
                { value: "scaffold-first", label: "Scaffold first" },
              ],
              multi: false,
            },
          }),
        ])
      )
      .mockResolvedValueOnce(mockMessage([textBlock("Got it. Drafting spec."), toolUseBlock("finish", { summary: "Plan: todo app, spec-first" })]));
    const awaitAnswer = vi.fn().mockResolvedValue({ userChoice: "spec-first" });

    const events = await collect(planMode(baseReq, { llmClient: { create }, awaitAnswer }));
    const types = events.map((e) => e.type);
    expect(types).toEqual([
      "agent_speak", // round 1 text
      "agent_decision",
      "agent_speak", // round 2 text
      "agent_done", // finish
    ]);
    expect(awaitAnswer).toHaveBeenCalledWith("d_a1");
    expect((events[3] as { summary: string }).summary).toContain("Plan: todo app");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("missing api key + no llmClient → speak warning + done", async () => {
    const orig = process.env.ANTHROPIC_AUTH_TOKEN;
    const orig2 = process.env.ANTHROPIC_API_KEY;
    const orig3 = process.env.OPENROUTER_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    const events = await collect(planMode(baseReq, {}));
    const types = events.map((e) => e.type);
    expect(types).toEqual(["agent_speak", "agent_done"]);
    expect((events[0] as { content: string }).content).toMatch(/ANTHROPIC_API_KEY|api key/i);

    if (orig !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = orig;
    if (orig2 !== undefined) process.env.ANTHROPIC_API_KEY = orig2;
    if (orig3 !== undefined) process.env.OPENROUTER_API_KEY = orig3;
  });

  it("LLM throws → error event", async () => {
    const create = vi.fn().mockRejectedValue(new Error("rate limited"));
    const events = await collect(planMode(baseReq, { llmClient: { create } }));
    expect(events.map((e) => e.type)).toEqual(["error"]);
    expect((events[0] as { message: string }).message).toMatch(/rate limited/);
  });

  it("LLM returns no tool_use → implicit done", async () => {
    const create = vi.fn().mockResolvedValueOnce(mockMessage([textBlock("I have no questions.")]));
    const events = await collect(planMode(baseReq, { llmClient: { create } }));
    expect(events.map((e) => e.type)).toEqual(["agent_speak", "agent_done"]);
  });

  it("emit_decision with no awaitAnswer wired → done early (test mode)", async () => {
    const create = vi.fn().mockResolvedValueOnce(
      mockMessage([
        toolUseBlock("emit_decision", {
          decision: { type: "ask", id: "d_x", prompt: "What's the goal?" },
        }),
      ])
    );
    const events = await collect(planMode(baseReq, { llmClient: { create } }));
    expect(events.map((e) => e.type)).toEqual(["agent_decision", "agent_done"]);
  });

  it("write_file → executeTool invoked → tool_result fed back → finish", async () => {
    const create = vi
      .fn<PlanModeLlmClient["create"]>()
      .mockResolvedValueOnce(
        mockMessage([
          toolUseBlock("write_file", {
            path: "app/page.tsx",
            content: "export default () => null",
          }),
        ])
      )
      .mockResolvedValueOnce(mockMessage([toolUseBlock("finish", { summary: "scaffold done" })]));
    const executeTool = vi.fn().mockResolvedValue({ result: "ok: 1 file" });

    const events = await collect(planMode(baseReq, { llmClient: { create }, executeTool }));
    expect(executeTool).toHaveBeenCalledWith("write_file", {
      path: "app/page.tsx",
      content: "export default () => null",
    });
    const types = events.map((e) => e.type);
    expect(types).toEqual(["agent_tool", "agent_tool", "agent_done"]);
    expect(JSON.stringify(create.mock.calls[1]![0].messages)).toContain("ok: 1 file");
  });

  it("run_bash with no executeTool → is_error tool_result, LLM retries", async () => {
    const create = vi
      .fn<PlanModeLlmClient["create"]>()
      .mockResolvedValueOnce(mockMessage([toolUseBlock("run_bash", { command: "ls" })]))
      .mockResolvedValueOnce(mockMessage([toolUseBlock("finish", { summary: "bail" })]));
    const events = await collect(planMode(baseReq, { llmClient: { create } }));
    expect(events.map((e) => e.type)).toEqual(["agent_done"]);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("malformed decision payload → tool_result is_error + LLM gets retry", async () => {
    const create = vi
      .fn<PlanModeLlmClient["create"]>()
      .mockResolvedValueOnce(mockMessage([toolUseBlock("emit_decision", { decision: { bad: true } })]))
      .mockResolvedValueOnce(mockMessage([toolUseBlock("finish", { summary: "abort" })]));
    const events = await collect(planMode(baseReq, { llmClient: { create } }));
    // First round emits no agent_decision (rejected); second round finishes.
    expect(events.map((e) => e.type)).toEqual(["agent_done"]);
    expect(create).toHaveBeenCalledTimes(2);
  });
});
