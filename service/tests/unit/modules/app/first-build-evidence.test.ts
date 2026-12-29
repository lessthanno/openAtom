import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { requestsVue3 } from "@/modules/app/turn/frontend-framework";
import { verifyStudioWorkspaceBeforeRepair } from "@/modules/app/studio-build-gate-repair";
import { detectBrowserDeliveryRequirements, assessBrowserDeliveryEvidence, type BrowserDeliveryEvidence } from "@/lib/browser-delivery-gate";
import { BROWSER_DELIVERY_GATE_SOURCE as source } from "@/modules/app/browser-delivery-gate-source";

describe("respect the requested generator", () => {
  it.each(["Build a Vue 3 checklist", "Vue.js 3 任务列表", "将 React 换成 Vue 3", "请用Vue3做一个清单", "做一个 Vue 3 数字合并游戏"])("honors %s", text => {
    expect(requestsVue3(text)).toBe(true);
  });
  it.each(["Explain Vue 3", "请避免使用 Vue 3 组件", "不用 Vue.js 3，换成 React", "Migrate from Vue 3 to React", "Vue 30", "a Vue 2 app", "Build without Vue 3", "不采用 Vue 3，采用 React"])("excludes %s", text => {
    expect(requestsVue3(text)).toBe(false);
  });
  it.each(["h('button', { onClick: add })", "h('form', {onSubmit: save})", 'h("input", {onChange: check})', "h('main', {onKeydown: play})", "window.addEventListener('keydown', move)"])("requires real interaction evidence for %s", text => {
    expect(detectBrowserDeliveryRequirements({ "frontend/src/App.tsx": text }).interaction).toBe(true);
  });
  it("settles a real mount diagnostic once without retrying unrelated errors", async () => {
    // Isolate the hydration failure produced by the actual assessment function.
    const mount = assessBrowserDeliveryEvidence({
      hydrated: false, documentStatus: 200, consoleErrors: [], pageErrors: [], requestFailures: [], badResponses: [],
      stuckLoading: [], interactions: [], persistence: [], downloads: [],
    } as unknown as BrowserDeliveryEvidence, { interaction: false, persistence: false, download: false });
    expect(mount.issues).toHaveLength(1);
    let attempts = 0;
    const result = await verifyStudioWorkspaceBeforeRepair({
      verify: async () => ++attempts === 1 ? mount : { ok: true, issues: [] },
    });
    expect(result.ok).toBe(true);
    expect(attempts).toBe(2);
    const invalid = { ok: false, issues: [...mount.issues, "Invalid board"] };
    attempts = 0;
    await verifyStudioWorkspaceBeforeRepair({ verify: async () => { attempts++; return invalid; } });
    expect(attempts).toBe(1);
  });

  it("keeps static render functions static", () => {
    expect(detectBrowserDeliveryRequirements({ "frontend/src/App.tsx": "h('main', {}, 'read only')" }).interaction).toBe(false);
  });
});

// Exercise the actual code embedded in the isolated Chromium runner.
const boardReader = source.slice(source.indexOf("async function readBoard("), source.indexOf("async function verifyBoardReadback("));
function board(cell: string, score = "0", best = "0") {
  const rows: Record<string,string[]> = {
    "[data-resume-cell]": [cell, "2", "", ""],
    "[data-resume-score]": [score], "[data-resume-best]": [best],
  };
  const read = runInNewContext(boardReader + "\nreadBoard", {
    getComputedStyle: () => ({ visibility: "visible" }),
    document: { querySelectorAll: (selector: string) => rows[selector].map(innerText => ({innerText, getClientRects: () => [1]})) },
  });
  return read({ evaluate: (fn: () => unknown) => fn() });
}

describe("check visible numeric values in the generated board", () => {
  it.each(["🌱\n4", "4 🌿", "🌻4", "4", "🌱 4 🌱"])("reads one unambiguous decorated number %s", async cell => {
    expect((await board(cell)).cells).toEqual(["4", "2", "", ""]);
  });
  it.each(["🌱", "-4", "+4", "4.5", "4 🌱 4", "4 4", "2e3", "4 points", "4/8", "1️⃣"])("rejects ambiguous or missing numbers %s", async cell => {
    await expect(board(cell)).rejects.toThrow();
  });
  it("keeps empty positions and rejects malformed score fields", async () => {
    expect((await board("")).cells).toEqual(["", "2", "", ""]);
    await expect(board("4", "得分 3")).rejects.toThrow();
    await expect(board("4", "1", "🌱3")).rejects.toThrow();
  });
});
