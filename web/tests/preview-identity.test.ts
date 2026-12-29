import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { respondToPreviewIdentity } from "../src/components/chat/workspace/preview-identity";

const origin = "https://3000-abc.e2b.app";
const frame = { postMessage: vi.fn() } as unknown as Window;
const send = vi.mocked(frame.postMessage);
const cache = new Map<string,string>();
const project = "abc123";
const request = (sid = project, host = origin, prior: Record<string,string> = {}) => ({
  source: frame, origin: host,
  data: { type: "oa:identity-request", scope: "oa-preview-" + sid, nonce: crypto.randomUUID(), prior },
} as MessageEvent);

beforeEach(() => {
  cache.clear();
  send.mockClear();
  vi.stubGlobal("localStorage", { getItem: cache.get.bind(cache), setItem: cache.set.bind(cache) });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("reuses only the requested project's identity across different runtime origins", () => {
  const other = "https://3000-new.e2b.app";
  respondToPreviewIdentity(request(), frame, origin, project);
  respondToPreviewIdentity(request(project, other), frame, other, project);
  respondToPreviewIdentity(request("xyz"), frame, origin, "xyz");
  expect(send.mock.calls[0][0].stored.playerId).toBeTruthy();
  expect(send.mock.calls[0][0].stored).toEqual(send.mock.calls[1][0].stored);
  expect(send.mock.calls[0][0].stored.playerId).not.toBe(send.mock.calls[2][0].stored.playerId);
  expect(send.mock.calls[1][1]).toBe(other);
});

it("carries forward the original owner and ignores arbitrary app storage keys", () => {
  const prior = { playerId: crypto.randomUUID(), "vue-task-user-id": "u_validrandomidentifier", other: "unknown" };
  respondToPreviewIdentity(request(project, origin, prior), frame, origin, project);
  expect(send.mock.calls[0][0].stored).toEqual({playerId: prior.playerId, "vue-task-user-id": prior["vue-task-user-id"]});
  respondToPreviewIdentity(request(project, origin, { playerId: crypto.randomUUID() }), frame, origin, project);
  expect(send.mock.calls[1][0].stored.playerId).toEqual(prior.playerId);
});

it.each(["https://3000-x.e2b.app.attacker.com", "http://3000-x.e2b.app", "null","https://3001-x.e2b.app"])("rejects untrusted origin %s", bad => {
  respondToPreviewIdentity(request(project, bad), frame, bad, project);
  expect(send).not.toHaveBeenCalled();
  expect(cache.size).toBe(0);
});

it("ignores a different project, source or trusted but unexpected origin", () => {
  respondToPreviewIdentity(request("stale"), frame, origin, project);
  respondToPreviewIdentity(request(), {} as Window, origin, project);
  respondToPreviewIdentity(request(), frame, "https://3000-y.e2b.app", project);
  expect(send).not.toHaveBeenCalled();
});

it("returns a failure on blocked storage rather than inventing a new owner", () => {
  vi.stubGlobal("localStorage", { getItem: () => {throw new Error("blocked");} });
  respondToPreviewIdentity(request(), frame, origin, project);
  expect(send.mock.calls[0][0].stored).toBeNull();
});
