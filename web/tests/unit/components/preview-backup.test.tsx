// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePreviewBackup } from "@/components/chat/workspace/use-preview-backup";
import { apiFetch } from "@/lib/apiUrl";

vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));

const origin = "https://3000-synthetic.e2b.app";
const frame = { postMessage: vi.fn() } as unknown as Window;
const previewIframeRef = {current: { contentWindow: frame } as HTMLIFrameElement};
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;

function Pane({ sid = "project" }: { sid?: string }) {
  const failed = usePreviewBackup({ sid, runtimeSid: "runtime", iframeUrl: origin + "/app?private", previewIframeRef });
  return failed ? <span>warning</span> : null;
}

function notify(source: Window = frame, from = origin, requestId = crypto.randomUUID()) {
  window.dispatchEvent(new MessageEvent("message", { origin: from, source, data: { type: "oa:preview-write", requestId } }));
  return requestId;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.mocked(apiFetch).mockReset().mockImplementation(async () => Response.json({ saved: true }));
  root = createRoot(host);
  act(() => root.render(<Pane />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("requires exact frame and origin and passes only the project binding", async () => {
  notify(window);
  notify(frame, origin + ".example");
  notify(frame, origin, "invalid" as ReturnType<typeof crypto.randomUUID>);
  expect(apiFetch).not.toHaveBeenCalled();
  let id = "";
  await act(async () => { id = notify(); });
  expect(apiFetch).toHaveBeenCalledWith("/api/app/project/preview-data", expect.objectContaining({
    method: "POST", body: JSON.stringify({runtimeSessionId: "runtime", previewUrl: origin}),
  }));
  expect(frame.postMessage).toHaveBeenCalledWith({type: "oa:preview-ack", requestId: id, saved: true}, origin);
});

it("coalesces concurrent writes into a second backup and clears a failure after success", async () => {
  vi.useFakeTimers();
  vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ error: { message: "Preview changed." } }, { status: 409 }));
  await act(async () => { notify(); notify(); notify(); });
  expect(apiFetch).toHaveBeenCalledOnce();
  expect(host.textContent).toBe("warning");
  expect(frame.postMessage).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(apiFetch).toHaveBeenCalledTimes(2);
  expect(frame.postMessage).toHaveBeenCalledTimes(3);
  expect(host.textContent).toBe("");
});

it("does not apply an old request to a new editor", async () => {
  let resolve!: (value: Response) => void;
  vi.mocked(apiFetch).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  notify();
  act(() => root.render(<Pane sid="another" />));
  await act(async () => { resolve(new Response(null, { status: 409 })); });
  expect(host.textContent).toBe("");
  expect(frame.postMessage).not.toHaveBeenCalled();
  await act(async () => { notify(); });
  expect(apiFetch).toHaveBeenLastCalledWith("/api/app/another/preview-data", expect.anything());
});

it.each([null, {}, { saved: false }, { saved: "true" }])("never confirms an ambiguous or failed checkpoint %j", async result => {
  vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(result));
  let id="";
  await act(async () => { id=notify(); });
  expect(frame.postMessage).toHaveBeenCalledWith({type: "oa:preview-ack", requestId: id, saved: false}, origin);
  expect(host.textContent).toBe("warning");
});

it("retries a busy checkpoint and a lost response without duplicating the app mutation", async () => {
  vi.useFakeTimers();
  vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({error:{code:"PREVIEW_SYNC_BUSY"}},{status:409}))
    .mockRejectedValueOnce(new Error("offline"));
  let id="";
  await act(async () => { id=notify(); });
  expect(frame.postMessage).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(apiFetch).toHaveBeenCalledTimes(3);
  expect(vi.mocked(apiFetch).mock.calls.map(c=>c[0])).toEqual(Array(3).fill("/api/app/project/preview-data"));
  expect(frame.postMessage).toHaveBeenCalledOnce();
  expect(frame.postMessage).toHaveBeenCalledWith({type: "oa:preview-ack", requestId: id, saved: true}, origin);
});

it("gives a single negative acknowledgement after three lost responses", async () => {
  vi.useFakeTimers();
  vi.mocked(apiFetch).mockRejectedValue(new Error("offline"));
  await act(async () => { notify(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(35000); });
  expect(apiFetch).toHaveBeenCalledTimes(3);
  expect(frame.postMessage).toHaveBeenCalledOnce();
  expect(frame.postMessage).toHaveBeenCalledWith(expect.objectContaining({saved:false}),origin);
  expect(host.textContent).toBe("warning");
});
