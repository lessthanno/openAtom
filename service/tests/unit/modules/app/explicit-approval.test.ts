import { beforeEach, describe, expect, it, vi } from "vitest";
import { prepareBuildCheckpoint } from "@/modules/app/turn/prepare-checkpoint";
import { planBuild } from "@/modules/app/turn/plan-build";
import { StudioTurnCancelledError } from "@/modules/app/turn/planner-answer";

const { wait, generate, cancelled } = vi.hoisted(() => ({ wait: vi.fn(), generate: vi.fn(), cancelled: vi.fn() }));
vi.mock("@/lib/session-events", () => ({ isTurnCancellationRequested: cancelled }));
vi.mock("@/modules/app/turn/planner-answer", async importOriginal => ({
  ...await importOriginal<typeof import("@/modules/app/turn/planner-answer")>(), waitForPlannerListAnswer: wait,
}));
vi.mock("@atoms-demo/harness", async importOriginal => ({
  ...await importOriginal<typeof import("@atoms-demo/harness")>(), generateStudioModelMessage: generate,
}));

const message = "Please show me a plan for approval before coding. Change the subtitle only.";
function run(prompt = message) {
  // Stop at the very first sandbox write. It must be unreachable without explicit approval.
  const write = vi.fn(async () => { throw new Error("first write"); });
  const ctx = {
    params: { message: prompt }, env: {}, runtimeSessionId: "test", turnId: "test-turn", session: { sessionId: "test" },
    services: { builderAnswerKey: (sid: string, request: string) => sid + ":" + request },
    workspace: { sandbox: { files: { write } } }, result: {}, recordTurnIncrement: vi.fn(), emitCancelled: vi.fn(),
    send: vi.fn(), emit: { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn(), agentDone: vi.fn() },
  };
  const done = prepareBuildCheckpoint(ctx as unknown as Parameters<typeof prepareBuildCheckpoint>[0]);
  return { ctx, write, done };
}
const answer = (action: string) => ["key", JSON.stringify({ answers: { __plan_action: action, __plan_feedback: "Use green" } })];

describe("pre-write approval for a follow-up turn", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    cancelled.mockResolvedValue(false);
    generate.mockResolvedValue({ message: { content: [{ type: "text", text: '{"summary":"Change only the subtitle."}' }] } });
  });
  const combined = "@Design Build a tiny app named Ink Bench for fountain pen collectors. Save an ink name and a short color note, show the latest entries first and a count, and keep them after reload. Before coding, ask me for a layout, a design theme and an exact subtitle as free text. Show a plan with my answers and wait for approval.";
  const questions = [
    { id: "layout", q: "Layout?", type: "choice", options: ["Grid", "List"] },
    { id: "style", q: "Theme?", type: "choice", options: ["Ocean", "Paper"] },
    { id: "subtitle", q: "Exact subtitle?", type: "text" },
  ];
  const questionnaire = { message: { content: [{ type: "text", text: JSON.stringify({ questions }) }] } };

  it.each([combined, "Show interactive Questions for layout and subtitle, then show the plan for approval."])(
    "requires answers and distinct approval before writing for %s", async (combined) => {
    generate.mockResolvedValueOnce(questionnaire);
    const clarification = Promise.withResolvers<string[]>();
    const approval = Promise.withResolvers<string[]>();
    wait.mockReturnValueOnce(clarification.promise).mockReturnValueOnce(approval.promise);
    const { ctx, write, done } = run(combined);
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
    expect(ctx.send).not.toHaveBeenCalled();
    expect(ctx.emit.agentQuestion).toHaveBeenCalledWith("lead", questions, expect.any(String));
    expect(write).not.toHaveBeenCalled();
    clarification.resolve(["key", JSON.stringify({ answers: { layout: "List", style: "Paper", subtitle: "Wet & dry" } })]);
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2));
    expect(wait.mock.calls[0][0].key).not.toBe(wait.mock.calls[1][0].key);
    expect(generate.mock.calls[1][0].messages[0].content).toContain("Exact subtitle? Wet & dry");
    expect(ctx.send.mock.calls[0][0].plan.status).toBe("awaiting_approval");
    expect(write).not.toHaveBeenCalled();
    approval.resolve(answer("approve"));
    await expect(done).rejects.toThrow("first write");
    expect(ctx.send.mock.calls.at(-1)?.[0].plan.status).toBe("approved");
  });

  it("rejects a plan action sent in place of clarification answers", async () => {
    generate.mockResolvedValueOnce(questionnaire);
    wait.mockResolvedValue(answer("approve"));
    const { ctx, write, done } = run(combined);
    expect(await done).toBeUndefined();
    expect(ctx.send).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(ctx.result).toHaveProperty("error");
  });

  it("collects input when a revision requests an interactive questionnaire instead of building one", async () => {
    generate.mockResolvedValueOnce({ message: { content: [{ type: "text", text: '{"summary":"First draft."}' }] } })
      .mockResolvedValueOnce(questionnaire);
    const revision = "Show me an interactive questionnaire before planning.";
    wait.mockResolvedValueOnce(["key", JSON.stringify({ answers: { __plan_action: "revise", __plan_feedback: revision } })])
      .mockResolvedValueOnce(["key", JSON.stringify({ answers: { layout: "Grid", style: "Paper", subtitle: "Journal" } })])
      .mockResolvedValueOnce(answer("reject"));
    const { ctx, write, done } = run();
    await done;
    expect(ctx.emit.agentQuestion).toHaveBeenCalledOnce();
    expect(ctx.send.mock.calls.map(([event]) => event.plan.status)).toEqual(["awaiting_approval", "awaiting_approval"]);
    expect(new Set(wait.mock.calls.map(([request]) => request.key)).size).toBe(3);
    expect(generate.mock.calls[2][0].messages[0].content).toContain("Exact subtitle? Journal");
    expect(generate.mock.calls[2][0].messages[0].content).not.toContain(revision);
    expect(write).not.toHaveBeenCalled();
  });

  it("asks again before patching even when the follow-up has no explicit approval keyword", async () => {
    generate.mockResolvedValueOnce(questionnaire);
    wait.mockResolvedValueOnce(null);
    const { ctx, write, done } = run("Build Ink Bench, an ink log with just ink name and color note, live count and saved rows newest first after reload. Ask me to choose the layout, design theme and a short subtitle before planning.");
    await done;
    expect(ctx.emit.agentQuestion).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
  });

  it("does not reconstruct a spec from a stopped draft with no implementation", async () => {
    wait.mockRejectedValueOnce(new StudioTurnCancelledError());
    const write = vi.fn();
    const emit = { agentEnter: vi.fn(), agentSpeak: vi.fn(), agentQuestion: vi.fn(), log: vi.fn(), fileEdit: vi.fn() };
    const ctx = {
      params: { message: "Build the collection app." }, directPatchMode: false, result: {}, env: {},
      normalizedHistory: [{ role: "user", content: "Build a collection." }, { role: "assistant", content: "A draft" }],
      persistedStudioResume: { runtimeState: { contextWindow: { plannerIntent: "Stopped proposal" } } },
      messageForClaude: "Build the collection app.", session: { sessionId: "sid" },
      workspace: { sandbox: { files: { write } } }, services: { builderAnswerKey: () => "request" },
      emit, finishCancelledStudioBuild: vi.fn(async () => true),
    };
    await planBuild(ctx as unknown as Parameters<typeof planBuild>[0]);
    expect(emit.agentQuestion).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
  });

  it("stays paused through revision and only continues for the new approval", async () => {
    const approval = Promise.withResolvers<string[]>();
    wait.mockResolvedValueOnce(answer("revise")).mockReturnValueOnce(approval.promise);
    const { ctx, write, done } = run();
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2));
    expect(ctx.emit.agentQuestion).not.toHaveBeenCalled();
    expect(ctx.emit.agentDone).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    const requests = ctx.send.mock.calls.map(call => call[0]);
    expect(requests.map(event => event.plan.status)).toEqual(["awaiting_approval", "awaiting_approval"]);
    expect(requests[1].requestId).not.toBe(requests[0].requestId);
    expect(wait.mock.calls[1][0].key).toBe("test:" + requests[1].requestId);
    expect(generate.mock.calls[1][0].messages[0].content).toContain("Use green");
    approval.resolve(answer("approve"));
    await expect(done).rejects.toThrow("first write");
    expect(ctx.send.mock.calls.at(-1)?.[0].plan.status).toBe("approved");
  });
  it.each([null, answer(""), answer("reject")].map(value => ({ value })))("fails closed when approval is missing ($value)", async ({ value }) => {
    wait.mockResolvedValueOnce(value);
    const { ctx, write, done } = run();
    expect(await done).toBeUndefined();
    expect(ctx.result).toHaveProperty("error");
    expect(write).not.toHaveBeenCalled();
  });
  it("does not edit when cancellation races with approval", async () => {
    wait.mockRejectedValueOnce(new StudioTurnCancelledError());
    const { ctx, write, done } = run();
    await done;
    expect(ctx.emitCancelled).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
  });
  it("keeps the approved plan in the direct patch path without a second discovery turn", async () => {
    const result = await planBuild({
      params: { message }, directPatchMode: true, normalizedHistory: [], existingSkillMd: "Original app",
      approvedPlan: { summary: "Use green", clarifications: "Exact subtitle? Wet & dry" }, messageForClaude: message, persistedStudioResume: {},
    } as unknown as Parameters<typeof planBuild>[0]);
    expect(result?.messageForClaude).toContain("Use green");
    expect(result?.messageForClaude).toContain("Wet & dry");
    expect(result?.implementationRequest).toContain("Wet & dry");
    expect(result?.implementationRequest).toContain("Use green");
    expect(result?.engineerSkillMd).toBe("Original app");
    expect(generate).not.toHaveBeenCalled();
  });
});
