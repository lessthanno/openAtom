// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalProblemSummary } from "@/components/chat/messages/message-problem";
import { useSendPrompt } from "@/components/chat/workspace/use-send-prompt";
import { useBuildEvents } from "@/components/chat/workspace/use-build-events";
import { apiFetch } from "@/lib/apiUrl";
import { projectStudioTerminalProblem, reconcileStudioTerminalHistory } from "@/lib/studioTurnProjection";
import type { ChatMessage } from "@/lib/types";

vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const request = vi.mocked(apiFetch);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  request.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const problem = projectStudioTerminalProblem("expected text was not visible after interaction", undefined, "en", {
  turnId: "failed-id", diagnosticId: "abcd1234",
});
const failed: ChatMessage = { role: "assistant", content: "", turnStatus: "failed", turnId: "failed-id", problem };
const history: ChatMessage[] = [{ role: "user", content: "Add a note" }, failed];

it("shows one compact failure, with public details on demand and a retry button", () => {
  const retry = vi.fn();
  act(() => root.render(<TerminalProblemSummary problem={{ ...problem, technicalDetails: "private output" }} onRetry={retry} />));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Browser check failed");
  const dialog = host.querySelector("dialog")!;
  expect(dialog.open).toBe(false);
  host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click();
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain("expected text did not appear");
  expect(dialog.textContent).toContain("Diagnostic ID abcd1234");
  expect(host.innerHTML).not.toContain("private output");
  dialog.querySelector("button")!.click();
  expect(dialog.open).toBe(false);
  Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Retry")!.click();
  expect(retry).toHaveBeenCalledTimes(1);
});

it("does not expose credentials, raw diagnostics or preview-only failures", () => {
  act(() => root.render(<TerminalProblemSummary problem={{ ...problem, message: "Authorization: Bearer private", diagnosticId: "not a valid id" }} />));
  expect(host.innerHTML).not.toContain("private");
  expect(host.innerHTML).not.toContain("Diagnostic ID");
  act(() => root.render(<TerminalProblemSummary problem={{ ...problem, surface: "preview" }} />));
  expect(host.innerHTML).toBe("");
});

function mount(messages = history) {
  const historyRef = { current: messages };
  const state = {
    historyRef,
    setHistory: (update: (values: ChatMessage[]) => ChatMessage[]) => { historyRef.current = update(historyRef.current); },
    lifecycleView: { conversationProblem: { ...problem, turnId: "stale", id: "agent:stale" } },
    lastPreviewBootPhase: { current: undefined },
    runtimeSidRef: { current: "session" }, appNameRef: { current: "Notes" },
    turnHadVerifiedPreviewRef: { current: new Map() }, pendingCompletionSummariesRef: { current: new Map() },
    followConversationTail: vi.fn(), getSavedSnapshotRestoreRef: () => "session",
    dispatchLifecycle: vi.fn(), raiseLocalProblem: vi.fn(), raiseStudioProblem: vi.fn(),
    activeTurnIdRef: { current: null as string | null },
  };
  const stub = new Proxy(state, {
    get(target, key) {
      if (typeof key === "string" && !(key in target)) {
        Reflect.set(target, key, key.endsWith("Ref") ? { current: null } : /^(set|clear)/.test(key) ? vi.fn() : false);
      }
      return Reflect.get(target, key);
    },
  }) as unknown as Parameters<typeof useSendPrompt>[0];
  let retry!: () => void;
  let events!: ReturnType<typeof useBuildEvents>;
  function Fixture() {
    retry = useSendPrompt(stub).retry;
    events = useBuildEvents(stub);
    return null;
  }
  act(() => root.render(<Fixture />));
  return { retry, events, ...state };
}

it("locks immediately, retires only the accepted retry, and resists stale terminal replay even after reload", async () => {
  const state = mount();
  let accept!: (response: Response) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { accept = resolve; }));
  state.retry();
  state.retry();
  expect(request).toHaveBeenCalledTimes(1);
  expect(state.historyRef.current[1].problem?.state).toBe("active");
  expect(state.dispatchLifecycle).toHaveBeenCalledWith(expect.objectContaining({ type: "attempt-posting", retryOfTurnId: "failed-id" }));
  await act(async () => accept(new Response(null, { headers: { "x-session-id": "session", "x-turn-id": "next" } })));
  expect(state.historyRef.current[1].problem?.state).toBe("superseded");
  expect(state.historyRef.current.at(-1)?.turnId).toBe("next");
  expect(state.dispatchLifecycle).toHaveBeenCalledWith({ type: "problem-superseded", problemId: "agent:failed-id" });
  for (const active of ["next", null]) {
    state.activeTurnIdRef.current = active;
    state.events.applyWebBuildEventRef.current({
      type: "turn_completed", turnId: "failed-id", terminalStatus: "failed", error: "expected text was not visible after interaction",
    }, { isReplay: true });
    const reloaded = reconcileStudioTerminalHistory(state.historyRef.current);
    expect(reloaded[1].problem).toMatchObject({ state: "superseded", action: "none", diagnosticId: "abcd1234" });
    expect(state.activeTurnIdRef.current).toBe(active);
    expect(reloaded).toHaveLength(3);
  }
});

it("retains the original failure when retry is rejected and does not cancel another run", async () => {
  const state = mount();
  request.mockResolvedValueOnce(new Response(JSON.stringify({ code: "BUILD_IN_PROGRESS", message: "Busy" }), { status: 409 }));
  await act(async () => state.retry());
  expect(request).toHaveBeenCalledTimes(1);
  expect(state.historyRef.current).toEqual(history);
  expect(state.dispatchLifecycle).toHaveBeenCalledWith(expect.objectContaining({ type: "attempt-rejected" }));
});

it("does not retry an older failure after a later prompt, completion or active run", () => {
  const state = mount([...history, { role: "user", content: "Add another" }]);
  state.retry();
  state.historyRef.current = [...history, { role: "assistant", turnId: "later", content: "Done", turnStatus: "completed" }];
  state.retry();
  state.historyRef.current = history;
  state.activeTurnIdRef.current = "live";
  state.retry();
  expect(request).not.toHaveBeenCalled();
});
