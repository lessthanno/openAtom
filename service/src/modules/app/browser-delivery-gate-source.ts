import { TASK_NETWORK_PROBE_SOURCE } from "./browser-probe-task-network";
import { TASK_ACTION_PROBE_SOURCE } from "./task-action-proof";
import { PROJECT_COVER_SOURCE } from "./project-cover-source";
import { PROBE_WORKSPACE_SOURCE } from "./browser-probe-workspace";

export const BROWSER_DELIVERY_GATE_SOURCE =
  PROBE_WORKSPACE_SOURCE +
  TASK_ACTION_PROBE_SOURCE +
  TASK_NETWORK_PROBE_SOURCE +
  PROJECT_COVER_SOURCE +
  String.raw`import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const previewUrl = process.argv[2];
const manifestPath = process.argv[3];
const entryFile = manifestPath && ["main.ts", "main.js", "main.tsx"].map(file => path.join(path.dirname(manifestPath), "frontend/src", file)).find(file => existsSync(file));
const mainEntry = entryFile && existsSync(entryFile) ? readFileSync(entryFile,"utf8") : "";
const expectedStack = /from\s*["']vue["']/.test(mainEntry) ? "vue"
  : /from\s*["']@angular\/platform-browser["']/.test(mainEntry) ? "angular"
  : /from\s*["']svelte["']/.test(mainEntry) ? "svelte"
  : /__studioMounted.*vanilla/.test(mainEntry) ? "vanilla" : "react";
// Runs inside the inspected document. The service verifies the selected entry
// independently, before accepting a native runtime signal or its bridge.
function hasMounted(stack) {
  const root = document.getElementById("root");
  if (stack==="vue") return !!root?.__vue_app__?.version?.startsWith("3.") &&
    root.__vue_app__._container===root && root._vnode?.component?.isMounted===true;
  if (stack==="angular") return !!root?.getAttribute("ng-version")?.startsWith("20.") && root.childElementCount>0;
  if (stack==="svelte" || stack==="vanilla") return root?.__studioMounted===stack && root.childElementCount>0;
  return [...document.querySelectorAll("*")].some(element =>
    Object.keys(element).some(key=>key.startsWith("__reactFiber$") || key.startsWith("__reactProps$")));
}
const previous = process.argv[4] === "interactions-only";
const gateMode = previous ? "all" : process.argv[4] || "all";
let verifiedContract = false;
const evidence = {
  version: 1,
  previewUrl: previewUrl || "",
  documentStatus: null,
  visibleTextLength: 0,
  bodyWidth: 0,
  bodyHeight: 0,
  mainVisibleTextLength: 0,
  mainWidth: 0,
  mainHeight: 0,
  hydrated: false,
  stuckLoading: [],
  consoleErrors: [],
  pageErrors: [],
  requestFailures: [],
  badResponses: [],
  manifestFound: false,
  manifestError: null,
  interactions: [],
  persistence: [],
  downloads: [],
};

function compact(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 800);
}

function isNonBlockingDevTransport(url) {
  try {
    const pathname = new URL(url).pathname;
    return pathname === "/@vite/client" || pathname.startsWith("/@vite/") || pathname.startsWith("/@react-refresh") || pathname === "/@fs/" || pathname.startsWith("/node_modules/.vite/");
  } catch {
    return false;
  }
}

function emit() {
  const encoded = Buffer.from(JSON.stringify(evidence)).toString("base64url");
  process.stdout.write("ATOMS_DELIVERY_EVIDENCE=" + encoded + "\n");
}

function replaceToken(value, token) {
  if (typeof value === "string") return value.replaceAll("{{probeToken}}", token);
  if (Array.isArray(value)) return value.map((item) => replaceToken(item, token));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceToken(item, token)]));
  return value;
}

function readManifest() {
  if (!manifestPath || !existsSync(manifestPath)) return null;
  evidence.manifestFound = true;
  try {
    const bytes = readFileSync(manifestPath);
    const manifest = JSON.parse(bytes.toString("utf8"));
    const hook = path.join(path.dirname(manifestPath), "frontend/src/useSavedGame.ts");
    if (existsSync(hook) && readFileSync(hook, "utf8").includes("@atoms-progress-cas-v1") && manifest?.progressContract !== "cas-v1") {
      throw new Error("Keep the supplied progressContract cas-v1 and its board verification.");
    }
    if (previous) {
      const digest = createRequire(import.meta.url)("node:crypto").createHash("sha256").update(bytes).digest("hex");
      verifiedContract = process.argv.includes("--verified-contract=" + digest);
    }
    if (!manifest || manifest.version !== 1) throw new Error('version must be 1 (numeric). Use {"version":1,"interactions":[{"name":"...","steps":[{"action":"click","selector":"..."}],"expect":{"selector":"...","textIncludes":"..."}}]} with real selectors.');
    for (const key of ["interactions", "persistence", "downloads"]) {
      if (manifest[key] !== undefined && !Array.isArray(manifest[key])) throw new Error(key + " must be an array");
    }
    return manifest;
  } catch (error) {
    evidence.manifestError = compact(error instanceof Error ? error.message : error);
    return null;
  }
}

async function requestJson(page, request) {
  if (new URL(request.url,page.url()).origin !== new URL(page.url()).origin) throw new Error("Probe requests must stay on the isolated app origin");
  return page.evaluate(async (input) => {
    const response = await fetch(input.url, {
      method: input.method || "GET",
      headers: { "content-type": "application/json", ...(input.headers || {}) },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      cache: "no-store",
      redirect: "error",
    });
    const text = await response.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {}
    return { ok: response.ok, status: response.status, data };
  }, request);
}

async function resetPage(page, origin) {
  await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
}

// A probe may assert synchronously while React is still saving. Navigation
// would abort that request. Playwright's earlier networkidle can already be true.
function observeProbeWrites(page, origin) {
  const pending = new Set();
  page.on("request", request => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && new URL(request.url()).origin === origin) pending.add(request);
  });
  page.on("requestfailed", request => pending.delete(request));
  page.on("requestfinished", request => pending.delete(request));
  return async () => {
    const deadline = Date.now() + 8000;
    do {
      // Allow the effect and any write queued behind the response to run.
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
      if (!pending.size) return;
      await delay(50);
    } while (Date.now() < deadline);
    throw new Error("Saving did not finish before the next browser check.");
  };
}

// Snapshot only the selected UI in the isolated probe. Never include values in evidence.
// Keep each cell separate: two boards can have the same visible text in different positions.
async function readProgress(page, selector, initialToken) {
  if (!selector) throw new Error("restoreAfterReload needs a stable expect.selector");
  const target = page.locator(selector).first();
  // A row named with this run's fresh token can first appear during the steps.
  // Only its initial baseline may be absent. Later reads still require visibility.
  if (initialToken && selector.includes(initialToken) && await target.count() === 0) return null;
  await target.waitFor({ state: "visible", timeout: 5000 });
  return target.evaluate(root => JSON.stringify([root, ...root.querySelectorAll("*")]
    .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
    .map(el => [
      [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(" "),
      el.matches("input,select,textarea") ? el.value : null,
      el.checked, el.getAttribute("aria-checked"), el.getAttribute("aria-valuenow")
    ])));
}

// Read the whole position independently of the single selector the model picked.
// Nothing from this snapshot or the anonymous player key is sent back in evidence.
async function readBoard(page) {
  const snapshot = await page.evaluate(() => {
    const visible = selector => [...document.querySelectorAll(selector)]
      .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
      .map(el => el.innerText.trim());
    return {
      // Only accept one visible integer. Ignore adjacent decorative pictograms,
      // never concatenate digit fragments or read a hidden data attribute.
      cells: visible("[data-resume-cell]").map(text =>
        text.match(/^(?:\p{Extended_Pictographic}\uFE0F?\s*)*(\d+)(?:\s*\p{Extended_Pictographic}\uFE0F?)*$/u)?.[1] ?? text
      ),
      current: visible("[data-resume-score]")[0],
      best: visible("[data-resume-best]")[0],
    };
  });
  const { cells, current, best } = snapshot;
  if (cells.length < 4 || !Number.isInteger(Math.sqrt(cells.length)) ||
      !cells.every(value => /^\d*$/.test(value)) || !/^\d+$/.test(current) || !/^\d+$/.test(best)) {
    throw new Error("Mark every visible cell in grid order with data-resume-cell and the numeric scores with data-resume-score and data-resume-best.");
  }
  return snapshot;
}

async function verifyBoardReadback(page, origin, expected) {
  const player = await page.evaluate(() => localStorage.getItem("playerId"));
  if (!player) throw new Error("A stable random playerId in localStorage is required to resume a saved game.");
  // A separate read-only client cannot see local saves, pending writes or IndexedDB.
  const reader = await page.context().browser().newContext({
    serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: "playerId", value: player }] }] },
  });
  try {
    const fresh = await reader.newPage();
    let read = false;
    await fresh.route("**/*", route => {
      const request = route.request();
      return new URL(request.url()).origin === origin && ["GET", "HEAD"].includes(request.method())
        ? route.continue() : route.abort();
    });
    fresh.on("response", response => {
      if (response.ok() && new URL(response.url()).pathname.startsWith("/api/") &&
          ["fetch", "xhr"].includes(response.request().resourceType())) read = true;
    });
    await resetPage(fresh, origin);
    if (!read || JSON.stringify(await readBoard(fresh)) !== JSON.stringify(expected)) {
      throw new Error("Fresh server read did not restore the exact board and both scores with just playerId. Save every move and finish pending writes.");
    }
  } finally {
    await reader.close();
  }
}

// A disposable client on the isolated probe origin. Expected network failures
// must never be injected in the preview, or hidden from the regular checks.
async function verifyProgressRecovery(browser, origin, token, source) {
  const player = await source.evaluate(() => localStorage.getItem("playerId"));
  const original = await requestJson(source, { url: "/api/progress", headers: { "X-Player": player } });
  if (!original.ok || !original.data?.state?.board) throw new Error("Missing persisted position for the progress conflict probe.");
  const state = original.data.state;
  const client = await browser.newContext({
    serviceWorkers: "block",
    storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: "playerId", value: token }] }] },
  });
  try {
    const tab = await client.newPage();
    const settle = observeProbeWrites(tab, origin);
    let offline = true, failed = 0, reads = 0;
    const writes = [];
    await tab.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/progress" && req.method() === "GET" && offline) {
        failed++;
        return route.abort("internetdisconnected");
      }
      return route.continue();
    });
    tab.on("response", response => {
      if (new URL(response.url()).pathname !== "/api/progress") return;
      if (response.request().method() === "GET" && response.ok()) reads++;
      if (response.request().method() === "PUT") writes.push(response.status());
    });
    await tab.goto(origin, { waitUntil: "domcontentloaded", timeout: 30000 });
    const warning = tab.locator("[data-progress-error]").first();
    await warning.waitFor({ state: "visible", timeout: 5000 }).catch(() => {
      throw new Error("Show [data-progress-error] when the first save read fails, even before game loads.");
    });
    offline = false;
    await tab.evaluate(() => window.dispatchEvent(new Event("online")));
    await warning.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {
      throw new Error("Clear the stale save warning after a successful online read.");
    });
    if (!failed || !reads || writes.length) throw new Error("Recover progress on online without writing an initial board.");
    await readBoard(tab);

    // A second writer wins revision 1. A stale tab must stop on 409, including
    // later key presses and online events. The existing isolated data is never touched.
    const req = { url: "/api/progress", headers: { "X-Player": token } };
    const body = { revision: 1, previous: "", stamp: token + "_winner", state };
    const winner = await requestJson(tab, { ...req, method: "PUT", body });
    if (!winner.ok || !winner.data?.saved) throw new Error("Could not store a concurrent progress save.");
    writes.length = 0;
    for (const key of ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]) {
      await tab.locator("main").first().press(key, { timeout: 5000 });
      await settle();
    }
    await tab.evaluate(() => window.dispatchEvent(new Event("online")));
    await settle();
    if (writes.length !== 1 || writes[0] !== 409 || !await warning.isVisible()) {
      throw new Error("After a conflicting save, show [data-progress-error] and block further writes until refresh.");
    }
    const stale = await requestJson(tab, { ...req, method: "PUT", body: {
      revision: 2, previous: token + "_loser", stamp: token + "_next", state: { ...state, best: state.best + 4 },
    } });
    const saved = await requestJson(tab, req);
    if (stale.status !== 409 || !saved.ok || saved.data?.stamp !== body.stamp || Number(saved.data?.revision) !== 1 ||
        JSON.stringify(saved.data?.state) !== JSON.stringify(state)) {
      throw new Error("Use the exact acknowledged progress version. Renumbering a stale branch must never overwrite another tab.");
    }
  } finally {
    await client.close();
  }
}

async function runInteractionStep(page, rawStep, token) {
  const step = replaceToken(rawStep, token);
  if (!step?.action || !step?.selector) throw new Error("each interaction step requires action and selector");
  const target = page.locator(step.selector).first();
  await target.waitFor({ state: "visible", timeout: 5_000 });
  switch (step.action) {
    case "click":
      await target.click({ timeout: 5_000 });
      return;
    case "fill":
      if (typeof step.value !== "string") throw new Error("fill steps require a string value");
      await target.fill(step.value, { timeout: 5_000 });
      return;
    case "select":
      if (typeof step.value !== "string") throw new Error("select steps require a string value");
      await target.selectOption(step.value, { timeout: 5_000 });
      return;
    case "check":
      await target.check({ timeout: 5_000 });
      return;
    case "press":
      if (typeof step.value !== "string") throw new Error("press steps require a string value");
      await target.press(step.value, { timeout: 5_000 });
      return;
    default:
      throw new Error("unsupported interaction action: " + step.action);
  }
}

async function assertInteractionExpectation(page, rawExpectation, token) {
  const expectation = replaceToken(rawExpectation, token);
  if (!expectation?.selector) throw new Error("expect.selector is required");
  const expected = page.locator(expectation.selector).first();
  await expected.waitFor({ state: "visible", timeout: 5_000 });
  if (expectation.textIncludes) {
    // The table can already exist when the save request is still pending.
    const deadline = Date.now() + 15000;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("expected text was not visible after interaction");
      const text = await expected.innerText({ timeout: Math.min(remaining, 350) }).catch(() => "");
      if (text.includes(expectation.textIncludes) && await expected.isVisible()) break;
      await delay(Math.min(100, remaining));
    }
  }
  if (expectation.hiddenSelector) {
    await page.locator(expectation.hiddenSelector).first().waitFor({ state: "hidden", timeout: 5_000 });
  }
}

if (!previewUrl) {
  evidence.pageErrors.push("preview URL is required");
  emit();
  process.exit(0);
}

let browser;
try {
  const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  const require = createRequire(import.meta.url);
  const { chromium } = require(path.join(globalRoot, "playwright-core"));
  browser = await chromium.launch({
    executablePath: process.env.ATOMS_CHROMIUM_PATH || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: true, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  // The preview is inspected read-only. The probe route installed later
  // permits writes on its own origin only.
  await context.route("**/*", route => ["GET", "HEAD", "OPTIONS"].includes(route.request().method()) ? route.continue() : route.abort());
  page.on("console", (message) => {
    const text = compact(message.text());
    // Chromium duplicates response failures as context-free console errors.
    // The response listener below records the URL, status, and resource type,
    // which is the evidence the assessor can classify safely.
    if (message.type() === "error" && !/^Failed to load resource: the server responded with a status of \d+/i.test(text)) {
      evidence.consoleErrors.push(text);
    }
  });
  page.on("pageerror", (error) => evidence.pageErrors.push(compact(error.message)));
  page.on("requestfailed", (request) => {
    const url = request.url();
    if (!isNonBlockingDevTransport(url) && ["document", "script", "stylesheet", "fetch", "xhr"].includes(request.resourceType())) {
      evidence.requestFailures.push(compact(request.resourceType() + " " + request.method() + " " + new URL(url).pathname + " -> " + request.failure()?.errorText));
    }
  });
  page.on("response", (response) => {
    const request = response.request();
    const resourceType = request.resourceType();
    if (
      !isNonBlockingDevTransport(response.url()) &&
      response.status() >= 400 &&
      ["document", "script", "stylesheet", "fetch", "xhr"].includes(resourceType)
    ) {
      evidence.badResponses.push(compact(resourceType + " " + request.method() + " " + new URL(response.url()).pathname + " -> " + response.status()));
    }
  });

  const response = await page.goto(previewUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  evidence.documentStatus = response?.status() ?? null;
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  await page
    .waitForFunction(
      hasMounted, expectedStack,
      { timeout: 10_000 }
    )
    .catch(() => {});
  // Collect readiness and dimensions from the same render. A page may use a
  // plain div for the scene. Never infer content from body or navigation alone.
  const content = await page.waitForFunction(() => {
    const visible = (element) => {
      if (element.closest('[hidden], [aria-hidden="true"]')) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    };
    const text = (element) => (element.innerText || "").replace(/\s+/g, " ").trim();
    const landmarks = [...document.querySelectorAll("main, [role='main'], [data-testid='main-content']")];
    let main = landmarks.find(element => visible(element) && text(element));
    if (!landmarks.length) {
      const chrome = "nav, header, footer, aside, [role=navigation], [role=banner], [role=contentinfo], [role=toolbar], [role=dialog], nextjs-portal";
      const inContent = element => !element.closest(chrome) && visible(element);
      const heading = [...document.querySelectorAll('h1,h2,[role=heading]')].find(el => inContent(el) && text(el));
      for (let box = heading?.parentElement; box && box !== document.body; box = box.parentElement) {
        if (visible(box) && [...box.querySelectorAll('button,input,select,textarea,[role=button]')].some(inContent)) {
          main = box;
          break;
        }
      }
    }
    if (!main) return false;
    const loading = [main, ...main.querySelectorAll("*")].some(el =>
      /^(?:loading(?:\s+.{0,80})?|please wait|starting)[.…]*$/i.test(text(el)) && visible(el)
    );
    if (loading) return false;
    const rect = main.getBoundingClientRect();
    return {
      inferred: !landmarks.length,
      mainVisibleTextLength: text(main).length,
      mainWidth: Math.round(rect.width),
      mainHeight: Math.round(rect.height),
    };
  }, undefined, { timeout: 10_000 }).then(handle => handle.jsonValue()).catch(error => {
    if (error.name !== "TimeoutError") throw error;
    return null;
  });

  const documentEvidence = await page.evaluate((hydrated) => {
    const bodyRect = document.body?.getBoundingClientRect();
    const visibleText = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
    const stuckLoading = [...document.querySelectorAll("body *")]
      .filter((element) => {
        const text = (element.textContent || "").trim();
        if (!/^(?:loading(?:\s+.{0,80})?|please wait|starting)[.…]*$/i.test(text)) return false;
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || "1") > 0 && rect.width > 0 && rect.height > 0;
      })
      .map((element) => (element.textContent || "").trim())
      .slice(0, 12);
    return {
      visibleTextLength: visibleText.length,
      bodyWidth: Math.round(bodyRect?.width || 0),
      bodyHeight: Math.round(bodyRect?.height || 0),
      hydrated,
      stuckLoading,
    };
  }, await page.evaluate(hasMounted, expectedStack));
  Object.assign(evidence, documentEvidence);

  const manifest = readManifest() || {};
  const editTasks = gateMode !== "persistence-only" && process.argv.includes("--verify-task-edit");
  const clearTasks = gateMode !== "persistence-only" && process.argv.includes("--verify-task-clear");
  const taskNetwork = gateMode !== "persistence-only" && process.argv.includes("--verify-task-network");
  const needsProbes = taskNetwork || editTasks || clearTasks || manifest?.persistence?.length || (gateMode !== "persistence-only" && (manifest?.interactions?.length || manifest?.downloads?.length));
  if (!needsProbes) await captureProjectCover(page, null).catch(() => {});
  if (needsProbes) {
    const origin = await startProbeWorkspace(manifestPath, manifest?.progressContract === "cas-v1" || taskNetwork || editTasks || clearTasks);
    if (editTasks || clearTasks) evidence.taskActions = await checkTaskActions(browser, origin, editTasks, clearTasks);
    if (taskNetwork) evidence.taskNetwork = await checkTaskNetwork(browser, origin);
    await protectProbeOrigin(page, origin);
    await resetPage(page, origin);
    await captureProjectCover(page, origin).catch(() => {});
    // An inferred content region still needs a working UI interaction.
    const needsInteraction = gateMode !== "persistence-only" || content?.inferred;
    const waitForWrites = observeProbeWrites(page, origin);
    for (const probe of needsInteraction ? manifest.interactions || [] : []) {
      const result = { name: compact(probe?.name || "interaction"), ok: false };
      const token = "atoms_probe_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
      try {
        await resetPage(page, origin);
        const verifyProgress = probe?.restoreAfterReload === true;
        const selector = verifyProgress ? replaceToken(probe.expect?.selector, token) : undefined;
        const verifyBoard = verifyProgress && probe.restoreBoard === true;
        const insertsToken = !verifyBoard && verifyProgress && Array.isArray(probe.steps) &&
          probe.steps.some(step => step?.action === "fill" && typeof step.value === "string" && step.value.includes("{{probeToken}}"));
        const initial = verifyBoard ? await readBoard(page) : verifyProgress ? await readProgress(page, selector, insertsToken ? token : undefined) : null;
        if (Array.isArray(probe?.steps) && probe.steps.length > 0) {
          for (const step of probe.steps) {
            await runInteractionStep(page, step, token);
            if (verifyBoard) {
              await waitForWrites();
              // Saving and drawing are independent. Pace direction keys like a player
              // so the next key does not land inside the previous move's transition.
              if (step.action === "press" && /^Arrow(Up|Down|Left|Right)$/.test(step.value)) await delay(350);
            }
          }
        } else {
          if (!probe?.selector) throw new Error("selector or non-empty steps are required");
          await runInteractionStep(page, { action: "click", selector: probe.selector }, token);
        }
        await assertInteractionExpectation(page, probe.expect, token);
        await waitForWrites();
        if (verifyProgress) {
          const changed = verifyBoard ? await readBoard(page) : await readProgress(page, selector);
          if (verifyBoard && (JSON.stringify(initial.cells) === JSON.stringify(changed.cells) ||
              Number(changed.current) <= 0 || Number(changed.best) < Number(changed.current))) {
            throw new Error("Move tiles and score before reload. Use multiple arrow directions, not just a best score change.");
          }
          if (initial === changed) throw new Error("No visible progress changed. Choose a stable region showing the new state, not a static heading.");
          await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
          await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
          await assertInteractionExpectation(page, probe.expect, token);
          if (verifyBoard) {
            if (JSON.stringify(await readBoard(page)) !== JSON.stringify(changed)) throw new Error("Board or scores reset on reload.");
            await verifyBoardReadback(page, origin, changed);
            if (manifest.progressContract === "cas-v1") {
              await verifyProgressRecovery(browser, origin, token, page);
              result.verifiedProgressRecovery = true;
            }
            result.restoredBoard = true;
          } else if (await readProgress(page, selector) !== changed) {
            throw new Error("Visible progress reset after reload. Restore stored state before writing defaults.");
          }
          result.restoredAfterReload = true;
        }
        result.ok = true;
      } catch (error) {
        result.detail = compact(error instanceof Error ? error.message : error);
      }
      evidence.interactions.push(result);
    }

    evidence.reusedPersistence = verifiedContract && Boolean(manifest.persistence?.length);
    for (const probe of evidence.reusedPersistence ? [] : manifest.persistence || []) {
      const result = { name: compact(probe?.name || "persistence"), ok: false };
      const token = "atoms_probe_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
      try {
        if (!probe?.write?.url || !probe?.read?.url || !probe?.cleanup?.url) {
          throw new Error("write, read, and cleanup requests are required");
        }
        if (![probe.cleanup.url, JSON.stringify(probe.cleanup.body)].some(value => value?.includes("{{probeToken}}"))) {
          throw new Error("cleanup must target this exact {{probeToken}} in its URL or body");
        }
        if (!JSON.stringify(probe.write).includes("{{probeToken}}")) throw new Error("write must include {{probeToken}}");
        try {
          const write = await requestJson(page, replaceToken(probe.write, token));
          if (!write.ok) throw new Error("write returned HTTP " + write.status);
          await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
          await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
          const read = await requestJson(page, replaceToken(probe.read, token));
          if (!read.ok) throw new Error("read after refresh returned HTTP " + read.status);
          if (!existsSync(path.join(isolated.dir, "pgdata", "PG_VERSION"))) throw new Error("Missing isolated PGlite disk storage after the write");
          if (!JSON.stringify(read.data).includes(token)) throw new Error("read after refresh did not contain the probe token");
        } finally {
          const cleanup = await requestJson(page, replaceToken(probe.cleanup, token));
          if (!cleanup.ok) throw new Error("cleanup returned HTTP " + cleanup.status);
        }
        result.ok = true;
      } catch (error) {
        result.detail = compact(error instanceof Error ? error.message : error);
      }
      evidence.persistence.push(result);
    }

    for (const probe of needsInteraction ? manifest.downloads || [] : []) {
      const result = { name: compact(probe?.name || "download"), ok: false };
      try {
        if (!probe?.selector) throw new Error("selector is required");
        const [download] = await Promise.all([
          page.waitForEvent("download", { timeout: 8_000 }),
          page.locator(probe.selector).first().click({ timeout: 5_000 }),
        ]);
        const filename = download.suggestedFilename();
        if (probe.filenamePattern && !new RegExp(probe.filenamePattern).test(filename)) {
          throw new Error("download filename did not match " + probe.filenamePattern);
        }
        const downloadedPath = await download.path();
        const bytes = downloadedPath ? statSync(downloadedPath).size : 0;
        if (bytes <= 0) throw new Error("downloaded file was empty");
        if (probe.contentIncludes) {
          const expectedContent = String(replaceToken(probe.contentIncludes, ""));
          const downloadedContent = downloadedPath ? readFileSync(downloadedPath, "utf8") : "";
          if (!downloadedContent.includes(expectedContent)) throw new Error("downloaded file did not contain required business data");
        }
        result.ok = true;
        result.filename = filename;
        result.bytes = bytes;
      } catch (error) {
        result.detail = compact(error instanceof Error ? error.message : error);
      }
      evidence.downloads.push(result);
    }
  }

  // Only a real browser probe can qualify an inferred region.
  if (content && (!content.inferred || evidence.interactions.some(probe => probe.ok) || evidence.downloads.some(probe => probe.ok))) {
    evidence.mainVisibleTextLength = content.mainVisibleTextLength;
    evidence.mainWidth = content.mainWidth;
    evidence.mainHeight = content.mainHeight;
  }
  await context.close();
} catch (error) {
  evidence.pageErrors.push(compact(error instanceof Error ? error.message : error));
} finally {
  discardProbeWorkspace();
  if (browser) await browser.close().catch(() => {});
  evidence.consoleErrors = [...new Set(evidence.consoleErrors)].slice(0, 20);
  evidence.pageErrors = [...new Set(evidence.pageErrors)].slice(0, 20);
  evidence.requestFailures = [...new Set(evidence.requestFailures)].slice(0, 20);
  evidence.badResponses = [...new Set(evidence.badResponses)].slice(0, 20);
  emit();
}
`;
