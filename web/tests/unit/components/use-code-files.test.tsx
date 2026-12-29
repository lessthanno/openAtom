// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiFetch } from "@/lib/apiUrl";
import type { FileMeta } from "@/components/chat/workspace/session-data";
import { useCodeFiles } from "@/components/chat/workspace/use-code-files";

vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));

const app = "frontend/src/App.tsx";
const reopenSandbox = vi.fn();
const state = { sid: "same-session", runtimeSid: "same-runtime", previewVersion: 0, reopenSandbox };
let host: HTMLDivElement;
let root: Root;
let requests: { path: string; signal: AbortSignal; reply: (payload: unknown) => void }[];

function View({ tab, turnId }: { tab: string; turnId?: string }) {
  const [files, setCodeFiles] = useState<FileMeta[]>([]);
  const [codeSelected, setCodeSelected] = useState<string | null>(app);
  const [content, setCodeContent] = useState<string | null>(null);
  useCodeFiles({
    ...state,
    activeTab: tab === "sheet" || tab === "file" ? "preview" : tab,
    fileSheetOpen: tab === "file",
    h5Sheet: tab === "sheet" ? "code" : null,
    lifecycle: { attempt: { turnId, execution: turnId ? "completed" : "running" } },
    setCodeFiles,
    codeSelected,
    setCodeSelected,
    setCodeContent,
  } as unknown as Parameters<typeof useCodeFiles>[0]);
  return (
    <div>
      {files.map((file) => file.path).join(",")}|{codeSelected}|{content}
    </div>
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  requests = [];
  // Deliberately resolve even aborted fetches, as a response body may already be decoding.
  vi.mocked(apiFetch).mockImplementation(
    (path, init) =>
      new Promise<Response>((resolve) => {
        requests.push({ path, signal: init!.signal!, reply: (payload) => resolve(Response.json(payload)) });
      })
  );
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function show(tab: string, turnId?: string) {
  return act(async () => root.render(<View tab={tab} turnId={turnId} />));
}
function finish(index: number, text: string) {
  return act(async () => {
    requests[index].reply({
      files: [
        { path: app, size: 10 },
        { path: text + ".css", size: 1 },
      ],
    });
    requests[index + 1].reply({ content: text });
  });
}

it.each(["code", "sheet"])("reloads the same file after approval and completion away from %s", async (tab) => {
  await show(tab);
  await finish(0, "before");
  expect(host.textContent).toBe(app + ",before.css|" + app + "|before");
  await show("preview");
  await show("preview", "edited");
  expect(requests).toHaveLength(2);
  await show(tab, "edited");
  expect(host.textContent).toBe("|" + app + "|");
  expect(requests[3].path).toBe(requests[1].path);
  await finish(2, "after");
  expect(host.textContent).toBe(app + ",after.css|" + app + "|after");
  expect(vi.mocked(apiFetch).mock.calls.every(([, init]) => init?.cache === "no-store")).toBe(true);
});

it("keeps only the latest completed turn when directory and content return out of order", async () => {
  await show("code");
  await show("code", "first");
  await finish(2, "first");
  await show("code", "second");
  expect(host.textContent).toBe("|" + app + "|");
  expect(requests.slice(0, 4).every((r) => r.signal.aborted)).toBe(true);
  await finish(4, "second");
  await finish(0, "obsolete");
  await show("code", "second");
  expect(requests).toHaveLength(6);
  expect(host.textContent).toBe(app + ",second.css|" + app + "|second");
});

it("loads the file sheet over Preview without selecting a directory default", async () => {
  await show("preview");
  expect(requests).toHaveLength(0);
  await show("file");
  expect(requests).toHaveLength(1);
  expect(requests[0].path).toContain("?path=" + encodeURIComponent(app));
  await act(async () => requests[0].reply({ content: "before" }));
  expect(host.textContent).toBe("|" + app + "|before");
  await show("file", "edited");
  await act(async () => requests[1].reply({ content: "after" }));
  expect(host.textContent).toBe("|" + app + "|after");
});

it.each(["App.vue", "app.component.ts", "App.svelte", "render.js"])(
  "selects the generated component %s after the transient React starter is retired",
  async (name) => {
    await show("code");
    const path = "frontend/src/" + name;
    await act(async () =>
      requests[0].reply({
        files: [
          { path: "README.md", size: 2 },
          { path, size: 10 },
        ],
      })
    );
    expect(requests[1].signal.aborted).toBe(true);
    expect(requests[2].path).toContain("?path=" + encodeURIComponent(path));
    await act(async () => requests[2].reply({ content: "real component" }));
    await act(async () => requests[1].reply({ content: "stale starter" }));
    expect(host.textContent).toBe("README.md," + path + "|" + path + "|real component");
  }
);
