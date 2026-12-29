import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeRuntimeState } from "@/lib/studioRuntimeState";
import { hasUnfinishedDiscussion, planningRetry, recoverInteraction, rememberAnswer, skipInitialPreviewCheck } from "@/components/chat/workspace/interaction-recovery";
import { useDecisionAnswers } from "@/components/chat/workspace/use-decision-answers";
import { apiFetch } from "@/lib/apiUrl";

const pending = normalizeRuntimeState({
  pendingQuestion: { requestId: "q", agentKey: "lead", questions: [{ id: "scope", type: "text", q: "What is the scope?" }] },
});
const user = { role: "user" as const, content: "Build an app", turnId: "turn" };
const check = { hasSource: false, cancelling: false, pending: false, loading: false, manual: false, restoring: false };

describe("planning recovery", () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reconstructs only the missing current speaker and keeps older answers", () => {
    const older = recoverInteraction("a", [], pending, "old").history[0]!;
    const history = [{ ...older, answers: { scope: "Old" } }, user];
    const result = recoverInteraction("a", history, pending, "turn");
    expect(result.history[0]).toEqual(history[0]);
    expect(result.history.at(-1)).toMatchObject({ turnId: "turn", questions: pending.pendingQuestion?.questions });
    expect(result.history.at(-1)?.answers).toBeUndefined();
    expect(hasUnfinishedDiscussion(result.history)).toBe(true);
    expect(recoverInteraction("a", result.history, pending, "turn").history).toEqual(result.history);
  });

  it("bridges refresh after a receipt without moving it to another session or request", () => {
    rememberAnswer("a", "q", { scope: "Drafts" });
    const result = recoverInteraction("a", [user], pending, "turn");
    expect(result.history.at(-1)?.answers).toEqual({ scope: "Drafts" });
    expect(result.runtime.pendingQuestion).toBeNull();
    expect(recoverInteraction("b", [user], pending, "turn").runtime.pendingQuestion).toBeTruthy();
    const next = { ...pending, pendingQuestion: { ...pending.pendingQuestion!, requestId: "q2" } };
    expect(recoverInteraction("a", [user], next, "turn").runtime.pendingQuestion).toEqual(next.pendingQuestion);
  });

  it("applies the second questionnaire receipt after the previous plan was revised", () => {
    const first = recoverInteraction("a", [user], pending, "turn").history.at(-1)!;
    const lead = {
      ...first,
      answers: { scope: "Drafts" },
      planDraft: { requestId: "p1", summary: "Draft plan", status: "awaiting_approval" as const },
    };
    const second = normalizeRuntimeState({
      pendingQuestion: { requestId: "q2", agentKey: "lead", questions: [{ id: "format", type: "text", q: "What format?" }] },
    });
    rememberAnswer("a", "q2", { format: "PDF" });
    const restored = recoverInteraction("a", [user, lead], second, "turn");
    expect(restored.history.at(-1)?.questions).toEqual(second.pendingQuestion?.questions);
    expect(restored.history.at(-1)?.answers).toEqual({ format: "PDF" });
    expect(restored.runtime.pendingQuestion).toBeNull();
  });

  it("does not infer approval or require tab storage", () => {
    vi.stubGlobal("sessionStorage", undefined);
    const plan = normalizeRuntimeState({ pendingQuestion: {
      requestId: "p", agentKey: "lead", questions: [{ id: "__plan__", type: "text", q: "Plan" }],
    } });
    const result = recoverInteraction("a", [user], plan, null);
    expect(result.history.at(-1)?.planDraft).toEqual({ requestId: "p", status: "awaiting_approval", summary: "Plan" });
    expect(result.runtime.pendingQuestion).toBeNull();
    expect(hasUnfinishedDiscussion(result.history)).toBe(true);
    expect(recoverInteraction("a", [user], plan, "turn").runtime.pendingQuestion).toEqual(plan.pendingQuestion);
    expect(hasUnfinishedDiscussion([{ ...result.history.at(-1)!, turnStatus: "failed" }])).toBe(false);
  });

  it("skips idle and question checks before a first preview while allowing builds, cancellation, and real restores", () => {
    expect(skipInitialPreviewCheck(check)).toBe(true);
    expect(skipInitialPreviewCheck({ ...check, pending: true, loading: true })).toBe(true);
    for (const change of [{ hasSource: true }, { cancelling: true }, { restoring: true }, { loading: true }]) {
      expect(skipInitialPreviewCheck({ ...check, ...change })).toBe(false);
    }
  });
});


vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useRef: (current: unknown) => ({ current }),
  useState: (value: unknown) => [value, vi.fn()],
}));

it.each([new Response(null, { status: 500 }), new TypeError("offline")])("releases Stop but keeps the question on a failed submission", async failure => {
  if (failure instanceof Response) vi.mocked(apiFetch).mockResolvedValueOnce(failure);
  else vi.mocked(apiFetch).mockRejectedValueOnce(failure);
  const state = {
    sidRef: { current: "app" }, activeTurnIdRef: { current: "turn" }, lastBuildTerminalRef: { current: null },
    pendingRequestRef: { current: "q" }, pendingQuestion: pending.pendingQuestion,
    clearStudioProblems: vi.fn(), setLoading: vi.fn(), setIsResumingLiveRun: vi.fn(), dispatchLifecycle: vi.fn(),
    setHistory: vi.fn(), raiseLocalProblem: vi.fn(),
  };
  const { onSubmitAnswers } = useDecisionAnswers(state as unknown as Parameters<typeof useDecisionAnswers>[0]);
  await onSubmitAnswers("lead", { scope: "Drafts" });
  expect(state.setLoading).toHaveBeenCalledWith(false);
  expect(state.dispatchLifecycle).toHaveBeenCalledWith({ type: "attempt-execution", execution: "idle", turnId: "turn" });
  expect(state.raiseLocalProblem).toHaveBeenCalledWith(expect.objectContaining({ code: "DECISION_SUBMIT_FAILED", surface: "composer" }));
  expect(state.pendingRequestRef.current).toBe("q");
  expect(state.setHistory).not.toHaveBeenCalled();
});

it("carries only the interrupted request's saved answers into planning", () => {
  const lead = recoverInteraction("a", [user], pending, "turn").history.at(-1)!;
  const answered = { ...lead, answers: { scope: "Notes", __plan_action: "approve", unrelated: "Ignore" } };
  expect(planningRetry([user, answered], user.content)).toEqual({
    skipped: false, pairs: [{ question: "What is the scope?", answer: "Notes" }],
  });
  expect(planningRetry([user, lead], user.content)).toEqual({ skipped: false, pairs: [] });
  expect(planningRetry([user, answered, user], user.content)).toBeUndefined();
  expect(planningRetry([user, answered], "Different")).toBeUndefined();
  expect(planningRetry([user, { ...answered, planDraft: { status: "approved", summary: "Approved" } }], user.content)).toBeUndefined();
});

it("does not send a stale approval or mark a queued decision as confirmed", async () => {
  const state = {
    sidRef: { current: "app" }, activeTurnIdRef: { current: "turn" }, lastBuildTerminalRef: { current: null },
    pendingRequestRef: { current: "new" }, pendingQuestion: { requestId: "new" },
    clearStudioProblems: vi.fn(), setLoading: vi.fn(), setRuntimeState: vi.fn(), dispatchLifecycle: vi.fn(),
    lifecycleRef: { current: { attempt: { turnId: "turn" } } }, setHistory: vi.fn(),
  };
  const { onSubmitAnswers } = useDecisionAnswers(state as unknown as Parameters<typeof useDecisionAnswers>[0]);
  vi.mocked(apiFetch).mockClear().mockResolvedValueOnce(Response.json({ ok: true }));
  await onSubmitAnswers("lead", { __plan_action: "approve" }, "old");
  expect(apiFetch).not.toHaveBeenCalled();
  await onSubmitAnswers("lead", { __plan_action: "approve" }, "new");
  expect(apiFetch).toHaveBeenCalledOnce();
  expect(state.setHistory).not.toHaveBeenCalled();
});

it("keeps the current choice list without replaying a plan action", () => {
  const options = ["整理: 编辑和清空已完成", "计划版: 包含整理的所有功能"];
  const lead = recoverInteraction("a", [user], pending, "turn").history.at(-1)!;
  const answered = { ...lead, questions: [{id:"scope", type:"choice" as const, options, q:"选择范围"}],
    answers: {scope:options[1], __plan_action:"approve"} };
  expect(planningRetry([user, answered], user.content)).toEqual({
    skipped:false, pairs:[{question:"选择范围",answer:options[1], options}],
  });
});
