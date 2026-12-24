// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { apiFetch } from "@/lib/apiUrl";
import { useReopenSandbox } from "@/components/chat/workspace/use-reopen-sandbox";
import { useDeployFrames } from "@/components/chat/workspace/use-deploy-frames";
import { usePreviewHealth } from "@/components/chat/workspace/use-preview-health";
import { useStudioSession } from "@/components/chat/workspace/use-studio-session";
import { usePreviewRetry } from "@/components/chat/workspace/use-preview-retry";
import { RESTORE_TIMEOUT_MS, STATUS_TIMEOUT_MS } from "@/components/chat/workspace/preview-request";

vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));

const request = vi.mocked(apiFetch);
const unmounts: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  request.mockReset();
});
afterEach(() => {
  unmounts.splice(0).forEach((run) => run());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(awaitingApproval = false) {
  const state = {
    sid: "app",
    loading: awaitingApproval,
    loadingRef: { current: awaitingApproval },
    pendingRequestRef: { current: awaitingApproval ? "plan" : null },
    activeTurnIdRef: { current: awaitingApproval ? "turn" : null },
    turnHadVerifiedPreviewRef: { current: new Map<string, boolean>() },
    setFollowBuildStream: vi.fn(),
    sidRef: { current: "app" },
    restoreSidRef: { current: "app" },
    verifiedPreviewRef: { current: false },
    isRestoring: true,
    lastPreviewBootPhase: { current: "" },
    isRestoringRef: { current: true },
    previewOperationSeqRef: { current: 0 },
    previewStatusSeqRef: { current: 0 },
    reopenInFlightRef: { current: null },
    runtimeSidRef: { current: null as string | null },
    publishInFlightRef: { current: false as false | "building" | "releasing" },
    preserveLoadedPreviewDuringRestart: vi.fn(),
    getSavedSnapshotRestoreRef: () => "app",
    setIsRestoring: vi.fn(),
    raiseLocalProblem: vi.fn(),
    setPreviewUrlPendingLoad: vi.fn(),
    schedulePreviewStatusPoll: vi.fn(),
  };
  const stub = new Proxy(state, {
    get(target, key) {
      if (typeof key === "string" && !(key in target)) {
        Reflect.set(target, key, key.endsWith("Ref") ? { current: null } : /^(set|clear|keep|finish|ensure|dispatch|preserve)/.test(key) ? vi.fn() : false);
      }
      return Reflect.get(target, key);
    },
  }) as unknown as Parameters<typeof useReopenSandbox>[0];
  let controls!: ReturnType<typeof useDeployFrames> & ReturnType<typeof useReopenSandbox> & ReturnType<typeof usePreviewHealth> & ReturnType<typeof usePreviewRetry>;
  function Fixture() {
    const restore = useReopenSandbox(stub);
    const runtime = Object.assign(stub, restore);
    controls = { ...useDeployFrames(runtime), ...restore, ...usePreviewHealth(runtime), ...usePreviewRetry(runtime) };
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Fixture)));
  unmounts.push(() => act(() => root.unmount()));
  return { state, get controls() { return controls; } };
}

describe("preview recovery", () => {
  it("checks the existing app instead of restoring when an approval has no runtime ID yet", async () => {
    const probe = vi.fn();
    const restore = vi.fn();
    const state = {
      sid: "app", serverSnapshot: {
        activeTurn: true, activeTurnId: "turn", hasRestorableSnapshot: true, history: [],
        runtimeState: { pendingQuestion: { requestId: "p", agentKey: "lead", questions: [{ id: "__plan__", type: "text", q: "Plan" }] } },
      },
      checkPreviewRuntimeRef: { current: probe }, reopenSandboxRef: { current: restore },
      turnHadVerifiedPreviewRef: { current: new Map() }, historyRef: { current: [] },
      sessionLoadGenerationRef: { current: 0 }, autoSent: { current: false }, bootstrapped: { current: false },
    };
    const stub = new Proxy(state, {
      get(target, key) {
        if (typeof key === "string" && !(key in target)) {
          Reflect.set(target, key, key.endsWith("Ref") ? { current: null } : /^(set|mark|raise|dispatch)/.test(key) ? vi.fn() : undefined);
        }
        return Reflect.get(target, key);
      },
    }) as unknown as Parameters<typeof useStudioSession>[0];
    function Session() {
      useStudioSession(stub);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Session)));
    unmounts.push(() => act(() => root.unmount()));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(probe).toHaveBeenCalledWith("mount");
    expect(restore).not.toHaveBeenCalled();
    expect(stub.pendingRequestRef.current).toBe("p");
  });

  it("probes only the existing preview during approval and keeps the stream attached", async () => {
    const view = mount(true);
    request.mockResolvedValueOnce(Response.json({ state: "active", sessionId: "runtime", previewUrl: "https://ready.test" }));
    await view.controls.checkPreviewRuntime();
    expect(view.state.setPreviewUrlPendingLoad).toHaveBeenCalledWith("https://ready.test", { forcePending: false });
    expect(view.state.runtimeSidRef.current).toBe("runtime");
    expect(view.state.activeTurnIdRef.current).toBe("turn");
    expect(view.state.pendingRequestRef.current).toBe("plan");
    expect(view.state.turnHadVerifiedPreviewRef.current.get("turn")).toBe(true);
    expect(view.state.setFollowBuildStream).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/app/app/status"]);
  });

  it.each([{ state: "expired" }, { state: "active", activeTurnId: "other" }])("ignores untrusted URLs during approval (%j)", async (status) => {
    const view = mount(true);
    request.mockResolvedValueOnce(Response.json({ ...status, previewUrl: "https://old.test" }));
    await view.controls.checkPreviewRuntime();
    expect(view.state.setPreviewUrlPendingLoad).not.toHaveBeenCalled();
    expect(view.state.setIsRestoring).toHaveBeenCalledWith(false);
    expect(view.state.activeTurnIdRef.current).toBe("turn");
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/app/app/status"]);
  });

  it("releases a stalled approval probe and checks status again without a sandbox restore", async () => {
    const view = mount(true);
    request.mockImplementationOnce(() => new Promise(() => {}));
    const wait = view.controls.checkPreviewRuntime();
    await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_TIMEOUT_MS); await wait; });
    expect(view.state.setIsRestoring).toHaveBeenCalledWith(false);
    expect(view.state.schedulePreviewStatusPoll).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(Response.json({ state: "active", previewUrl: "https://ready.test" }));
    await view.controls.checkPreviewRuntime("poll");
    expect(view.state.setPreviewUrlPendingLoad).toHaveBeenCalledWith("https://ready.test", { forcePending: false });
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/app/app/status", "/api/app/app/status"]);
  });

  it("times out a stalled status check, then coalesces retries and reuses a ready runtime", async () => {
    const view = mount();
    request.mockImplementationOnce(() => new Promise(() => {}));
    const wait = view.controls.reopenSandbox();
    await view.controls.reopenSandbox();
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_TIMEOUT_MS); await wait; });
    expect(view.state.raiseLocalProblem).toHaveBeenCalledWith(expect.objectContaining({ action: "retry-preview" }));
    expect(view.state.reopenInFlightRef.current).toBeNull();
    expect(view.state.setIsRestoring).toHaveBeenLastCalledWith(false);
    request.mockResolvedValueOnce(Response.json({ state: "active", sessionId: "runtime", previewUrl: "https://example.test" }));
    await act(async () => {
      view.controls.retryPreviewRecovery();
      view.controls.retryPreviewRecovery();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(view.state.setPreviewUrlPendingLoad).toHaveBeenCalledWith("https://example.test", { forcePending: true });
    expect(view.state.verifiedPreviewRef.current).toBe(true);
  });

  it("remembers a successfully restored runtime for the next edit", async () => {
    const view = mount();
    request.mockResolvedValueOnce(Response.json({ state: "expired" }));
    request.mockResolvedValueOnce(Response.json({ sessionId: "runtime", previewUrl: "https://restored.test", state: "active" }));
    await view.controls.reopenSandbox();
    expect(view.state.verifiedPreviewRef.current).toBe(true);
    expect(view.state.setPreviewUrlPendingLoad).toHaveBeenCalledWith("https://restored.test", { forcePending: true });
  });

  it("shows the slow exit after 45 seconds and discards a late response after stopping", async () => {
    const view = mount();
    request.mockResolvedValueOnce(Response.json({ state: "expired" }));
    let finish!: () => void;
    request.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve(Response.json({ sessionId: "old", previewUrl: "https://old.test" }));
    }));
    const pending = view.controls.reopenSandbox();
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(view.controls.slowRestore).toBe(true);
    view.controls.stopPreviewWait();
    await pending;
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(view.state.setPreviewUrlPendingLoad).not.toHaveBeenCalled();
    expect(view.state.verifiedPreviewRef.current).toBe(false);
    expect(view.state.raiseLocalProblem).toHaveBeenCalledWith(expect.objectContaining({ code: "PREVIEW_WAIT_STOPPED", action: "retry-preview" }));
  });

  it("bounds an unterminated stream and releases the restore lock", async () => {
    const view = mount();
    request.mockResolvedValueOnce(Response.json({ state: "expired" }));
    request.mockResolvedValueOnce(new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } }));
    const pending = view.controls.reopenSandbox();
    await act(async () => { await vi.advanceTimersByTimeAsync(1 + RESTORE_TIMEOUT_MS); await pending; });
    expect(view.state.setIsRestoring).toHaveBeenLastCalledWith(false);
    expect(view.state.reopenInFlightRef.current).toBeNull();
    expect(view.state.raiseLocalProblem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "PREVIEW_RESTORE_TIMEOUT", action: "retry-preview" }));
  });

  it("polls an existing server restore without sending a second restore", async () => {
    const view = mount();
    request.mockResolvedValueOnce(Response.json({ state: "expired" }));
    request.mockResolvedValueOnce(Response.json({ code: "PREVIEW_RESTORE_IN_PROGRESS" }, { status: 409 }));
    await view.controls.reopenSandbox();
    request.mockResolvedValueOnce(Response.json({ state: "stale" }));
    await view.controls.checkPreviewRuntime("poll");
    await view.controls.reopenSandbox();
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/app/app/status", "/api/app/app/runtime/restore", "/api/app/app/status"]);
    expect(view.state.schedulePreviewStatusPoll).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS); });
    expect(view.state.raiseLocalProblem).toHaveBeenCalledWith(expect.objectContaining({ code: "PREVIEW_RESTORE_TIMEOUT", action: "retry-preview" }));
  });
});

it("verifies the same runtime during release without waiting for deployment or locking again", async () => {
  const { state, controls } = mount();
  state.runtimeSidRef.current = "preview";
  state.publishInFlightRef.current = "building";
  controls.applyDeployFrame({ phase: "prebuilding" });
  await controls.checkPreviewRuntime("poll");
  expect(request).not.toHaveBeenCalled();
  controls.applyDeployFrame({ phase: "packaging" });
  expect(state.schedulePreviewStatusPoll).toHaveBeenLastCalledWith(0);
  const active = { state: "active", sessionId: "preview", previewUrl: "https://ready.test" };
  for (const res of [
    Response.json({ ...active, state: "deploying" }),
    Response.json({ ...active, sessionId: "other" }),
    Response.json(active, { status: 503 }),
  ]) {
    request.mockResolvedValueOnce(res);
    await controls.checkPreviewRuntime("poll");
    expect(state.setPreviewUrlPendingLoad).not.toHaveBeenCalled();
    expect(state.schedulePreviewStatusPoll).toHaveBeenLastCalledWith(2_500);
  }
  request.mockResolvedValueOnce(Response.json(active));
  await controls.checkPreviewRuntime("poll");
  expect(state.setPreviewUrlPendingLoad).toHaveBeenCalledWith(active.previewUrl, { forcePending: false });
  for (const phase of ["packaging", "fly-launching", "fly-deploying", "publish-verifying"]) {
    controls.applyDeployFrame({ phase });
  }
  expect(state.preserveLoadedPreviewDuringRestart).toHaveBeenCalledOnce();
  expect(state.publishInFlightRef.current).toBe("releasing");
});
