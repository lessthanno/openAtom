import { describe, expect, it, vi } from "vitest";
import { BROWSER_DELIVERY_GATE_SOURCE as runner } from "@/modules/app/browser-delivery-gate-source";
import { taskActionInstruction } from "@/modules/app/task-action-proof";

// Execute the interaction loop shipped into the sandbox, with a deterministic
// locator implementation. No browser, user database or network is required.
const block = (from: string, to: string) => {
  const start = runner.indexOf(from);
  const end = runner.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error("Missing browser runner block: " + from);
  return runner.slice(start, end);
};
const run = new Function("page", "manifest", "readBoard", "delay", "verifyBoardReadback", "verifyProgressRecovery", [
  block("function compact(", "function isNonBlockingDevTransport("),
  block("function replaceToken(", "function readManifest("),
  block("async function readProgress(", "async function readBoard("),
  block("async function runInteractionStep(", "if (!previewUrl)"),
  "return (async () => {",
  "const origin = 'http://127.0.0.1', browser = {}, needsInteraction = true, evidence = { interactions: [] };",
  "const resetPage = async () => {}, waitForWrites = async () => {};",
  block("for (const probe of needsInteraction ?", "evidence.reusedPersistence ="),
  "return evidence.interactions[0]; })()",
].join("\n"));

const toggle = {
  name: "toggle", restoreAfterReload: true,
  steps: [
    { action: "fill", selector: "input", value: "{{probeToken}}-t" },
    { action: "click", selector: "add" }, { action: "click", selector: "toggle" },
  ],
  expect: { selector: 'row:has-text("{{probeToken}}-t")', textIncludes: "已完成" },
};

const fixture = (mode = "ok") => {
  let title = "", present = mode === "existing", checked = false, reloaded = false;
  return {
    reload: vi.fn(async () => { reloaded = true; }),
    waitForLoadState: async () => {},
    locator(selector: string) {
      const exists = () => !selector.startsWith("row") ||
        (present && (!reloaded || mode !== "lost") && selector.includes(title));
      return { first: () => ({
        count: async () => Number(exists()),
        isVisible: exists,
        waitFor: async () => { if (!exists()) throw new Error("missing row"); },
        innerText: async () => title + (checked ? "已完成" : "进行中"),
        evaluate: async () => JSON.stringify([title, checked && !(reloaded && mode === "reset")]),
        fill: async (t: string) => { title = t; },
        click: async () => {
          if (selector === "add") present = mode !== "never-added";
          if (selector === "toggle") checked = true;
        },
        press: async () => {},
      }) };
    },
  };
};

describe("isolated interaction verification", () => {
  it("a newly filled token row is absent initially, visible after adding and identical after reload", async () => {
    const page = fixture();
    expect(await run(page, { interactions: [toggle] })).toMatchObject({ ok: true, restoredAfterReload: true });
    expect(page.reload).toHaveBeenCalledOnce();
  });
  it.each(["never-added", "lost", "reset"])("still rejects %s", async mode => {
    expect((await run(fixture(mode), { interactions: [toggle] })).ok).toBe(false);
  });
  it("requires fixed selectors before the interaction", async () => {
    const fixed = { ...toggle, expect: { selector: "row" } };
    expect(await run(fixture(), { interactions: [fixed] })).toMatchObject({ ok: false, detail: "missing row" });
  });
  it("does not exempt an absent token unrelated to input", async () => {
    expect((await run(fixture(), { interactions: [{ ...toggle, steps: toggle.steps.slice(1) }] })).ok).toBe(false);
  });
  it("rejects unchanged visible regions", async () => {
    const unchanged = { steps: [{ action: "click", selector: "other" }], expect: { selector: "input" }, restoreAfterReload: true };
    expect((await run(fixture(), { interactions: [unchanged] })).detail).toMatch(/No visible progress/);
  });
  it.each([0, 4])("paces arrows and requires positive score and fresh readback, score %d", async score => {
    const sleep = vi.fn(), readback = vi.fn(), recovery = vi.fn();
    const sample = vi.fn().mockResolvedValueOnce({ cells: [2, 2], current: 0, best: 0 })
      .mockResolvedValue({ cells: [4, 2], current: score, best: 4 });
    const probe = { restoreBoard: true, restoreAfterReload: true, expect: { selector: "main" },
      steps: ["ArrowLeft", "ArrowDown"].map(value => ({ action: "press", selector: "main", value })) };
    const result = await run(fixture(), { progressContract: "cas-v1", interactions: [probe] }, sample, sleep, readback, recovery);
    expect(result.ok).toBe(score > 0);
    expect(sleep.mock.calls).toEqual([[350], [350]]);
    expect(readback).toHaveBeenCalledTimes(Number(score > 0));
    expect(recovery).toHaveBeenCalledTimes(Number(score > 0));
  });
  it("keeps the task operation id independent of a title", () => {
    expect(taskActionInstruction({ edit: true, clearCompleted: true })).toMatch(/never by title.*conditional version/);
  });
});


describe("disposable app startup", () => {
  const boot = new Function("existsSync", "readFileSync", "writeFileSync", "path", "dir", "port",
    block("  const legacy =", "  const child = spawn") + "\nreturn args;");
  it.each(['"watch", ', '"watch", "--clear-screen=false", '])("does not start a database watcher in the copy with %s", flag => {
    const write = vi.fn();
    const script = '[tsxBin, ' + flag + '"backend/src/index.ts"]';
    boot(() => true, () => script, write, { join: (...parts: string[]) => parts.join("/") }, "/copy", 9000);
    expect(write.mock.calls).toEqual([["/copy/scripts/dev.mjs", '[tsxBin, "backend/src/index.ts"]']]);
  });
  it("leaves an unknown custom launcher alone", () => {
    const write = vi.fn();
    boot(() => true, () => "custom()", write, { join: (...parts: string[]) => parts.join("/") }, "/copy", 9000);
    expect(write).not.toHaveBeenCalled();
  });
  it("waits on reads only during a temporary API outage", async () => {
    const now = { now: vi.fn(() => 0) };
    const statuses = [200, 503, 200, 200];
    const fetch = vi.fn(async () => {
      const status = statuses.shift();
      if (status === undefined) throw new Error("Unexpected request");
      return { status, ok: status === 200 };
    });
    const startup = new Function("fetch", "Date", "delay",
      'return (async () => { const isolated = {}, child = {exitCode:null,signalCode:null}, checkApi=true, legacy=false, origin="http://test", failed=false;'
      + block("  const deadline = Date.now() + 35000", "  throw new Error(\"Isolated app did not start.") + 'return null; })()');
    await expect(startup(fetch, now, async () => { if (!statuses.length) throw Error("No progress"); })).resolves.toBe("http://test");
    expect(fetch.mock.calls.map(c => (c as unknown[])[0])).toEqual(["http://test", "http://test/api/health", "http://test", "http://test/api/health"]);
    for (const call of fetch.mock.calls) expect((call as unknown[])[1]).not.toHaveProperty("method");
  });
});
