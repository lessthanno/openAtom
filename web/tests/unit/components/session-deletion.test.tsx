// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiFetch } from "@/lib/apiUrl";
import { deletionKey } from "@/lib/studioProjectDeletion";
import { flushSessionRemote, saveSessionRemoteDebounced, seedSessionHistoryRevision } from "@/components/chat/workspace/session-persistence";
import { useSessionPersistence } from "@/components/chat/workspace/use-session-persistence";

vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));
const request = vi.mocked(apiFetch);
const sid = "0123456789ab";
const other = "bbbbbbbbbbbb";
const snapshot = { buildType: "app", history: [], builtAgent: null } as const;
const state = {
  sid, router: { replace: vi.fn() }, bootstrapped: { current: true }, pageUnloadRef: { current: false },
  runtimeSidRef: { current: null }, restoreSidRef: { current: null }, getSavedSnapshotRestoreRef: () => sid,
  reopenSandbox: vi.fn(), persistedRuntimeState: {}, hasPersistableSession: false,
};
let root: Root;
function Workspace({ id }: { id: string }) {
  useSessionPersistence({ ...state, sid: id } as never);
  return <textarea />;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.mockReset();
  state.bootstrapped.current = true;
  seedSessionHistoryRevision(sid, 1);
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Workspace id={sid} />));
});
afterEach(async () => {
  act(() => root.unmount());
  await flushSessionRemote();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function announce(id: string) {
  window.dispatchEvent(new StorageEvent("storage", { key: deletionKey, newValue: id }));
}

it("only discards saves for a project confirmed deleted, including late saves on pagehide", async () => {
  saveSessionRemoteDebounced(sid, { ...snapshot, history: [] });
  saveSessionRemoteDebounced(other, { ...snapshot, history: [] });
  announce(other);
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ session: null }));
  await act(async () => announce(sid));
  expect(state.router.replace).toHaveBeenCalledWith("/");
  expect(state.reopenSandbox).not.toHaveBeenCalled();
  saveSessionRemoteDebounced(sid, { ...snapshot, history: [] });
  request.mockResolvedValueOnce(Response.json({ session: { historyRevision: 2 } }));
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  expect(request.mock.calls.map(([url]) => url)).toEqual([`/api/session/${sid}?exists=1`, `/api/session/${other}`]);
});

it("keeps the project through temporary failures, coalesces focus with visibility, and retries on return", async () => {
  request.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ session: { id: sid } }));
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
  }
  expect(request).toHaveBeenCalledTimes(4);
  expect(state.router.replace).not.toHaveBeenCalled();
  expect(state.reopenSandbox).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(Response.json({ session: null }));
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(state.router.replace).toHaveBeenCalledOnce();
});

it("ignores a late missing response after switching projects", async () => {
  let finish!: (response: Response) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  window.dispatchEvent(new Event("focus"));
  act(() => root.render(<Workspace id={other} />));
  await act(async () => finish(Response.json({ session: null })));
  expect(state.router.replace).not.toHaveBeenCalled();
});
