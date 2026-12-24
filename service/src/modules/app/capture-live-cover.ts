import type { Sandbox } from "e2b";
import { projectCoverJpeg } from "@/lib/project-cover";
import { PROJECT_COVER_SOURCE } from "./project-cover-source";

// Use only the preview already running in this VM. No public URL, project
// paths, session credentials or app data are interpolated into the command.
const COMMAND = `cd / && node --input-type=commonjs - - - all --project-cover <<'ATOMS_LIVE_COVER'
${PROJECT_COVER_SOURCE}
` + String.raw`
const previewUrl = "http://127.0.0.1:3000";
const gateMode = process.argv[4];
const evidence = {};
let stage = "browser";

function ready() {
  const visible = el => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0 &&
      box.left < innerWidth && box.right > 0 && style.visibility !== "hidden" && Number(style.opacity) > 0;
  };
  const body = document.body;
  if (!body || !visible(body) || document.querySelector("vite-error-overlay,[data-atoms-transient-scaffold],#__next_error__")) return false;
  const main = body.querySelector("main,[role=main]") || body;
  const text = (main.innerText || "").trim();
  if (!visible(main) || text.length < 8 || /preview is starting|starting preview|internal server error|failed to resolve import|application error:|unhandled runtime error|something went wrong|this page could not be found|your blank canvas is ready|^\s*(?:404|500|502|503)\b/i.test(text)) return false;
  if (/(?:^|\n)\s*(?:error\b|(?:failed|unable) to (?:load|fetch)|could not (?:load|fetch)|network error|unexpected token|加载失败|请求失败|网络错误|无法加载)|\b(?:TypeError|ReferenceError|SyntaxError|failed to fetch|is not a function|cannot read properties of)\b/i.test(body.innerText)) return false;
  return ![main, ...main.querySelectorAll("*")].some(el =>
    (el.matches('[aria-busy=true],[role=progressbar]') ||
      /^(?:loading(?:\s+.{0,80})?|please wait|starting|加载中|正在加载)[.…]*$/i.test((el.innerText || "").trim())) && visible(el));
}

// A page consisting entirely of private records can become an empty sheet.
// Inspect only the redacted JPEG in a blank page, never on the app origin.
async function hasLayout(raw) {
  const image = new Image();
  image.src = "data:image/jpeg;base64," + raw;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 60;
  const brush = canvas.getContext("2d");
  brush.drawImage(image, 0, 0, 96, 60);
  const pixels = brush.getImageData(0, 0, 96, 60).data;
  let edges = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    for (const delta of [4, 384]) {
      if (i < delta || (delta === 4 && i % 384 === 0)) continue;
      if ([0, 1, 2].some(c => Math.abs(pixels[i+c] - pixels[i+c-delta]) >= 12)) edges++;
    }
  }
  return edges >= 30;
}

function staticResource(url, kind) {
  // No other documents, uploads or API endpoints (even if requested as
  // images/scripts). Vite serves CSS imports as JS and dev modules by name.
  // Next development chunk names can include escaped brackets and spaces.
  const path = url.pathname.replace(/%(?:5b|5d|28|29|20)/gi, "_");
  if (kind === "document") return url.href === previewUrl + "/";
  if (/^\/api|%|(?:^|\/)(?:api|graphql|rpc|uploads?|avatars?|profiles?|private|storage|attachments?|user-content|data)(?:\/|$)/i.test(path)) return false;
  if (path.startsWith("/@fs/")) {
    if (!/^\/@fs\/home\/user\/app\/(?:frontend\/)?node_modules\//.test(path)) return false;
  } else if (path.startsWith("/@")) {
    return kind === "script" && /^\/@(?:vite\/(?:client|env)|react-refresh|id\/(?:@[\w.-]+\/)?[a-zA-Z][\w.-]*(?:\/[\w.-]+)*)$/.test(path);
  }
  if (kind === "script") return /\.(?:[cm]?[jt]sx?|css|svg)$/i.test(path);
  if (kind === "stylesheet") return /\.css$/i.test(path);
  if (kind === "image") return /\.(?:png|jpe?g|avif|webp|gif|svg|ico)$/i.test(path);
  return kind === "font" && /\.(?:woff2?|ttf|otf)$/i.test(path);
}

// A server-rendered document can contain the whole dataset before any
// browser requests run. Never interpret or forward Next hydration payloads.
async function staticDocument(response) {
  const headers = response.headers();
  if (!/^text\/html\b/i.test(headers["content-type"] || "") || /private/i.test(headers["cache-control"] || "")) return false;
  const html = await response.text();
  if (html.length > 1_000_000 || /__next_f\b|__NEXT_DATA__|__INITIAL_STATE__|__PRELOADED_STATE__|__NUXT__|data-reactroot\b|__APOLLO_STATE__/i.test(html)) return false;
  const root = /<div\b[^>]*\bid\s*=\s*["'](?:root|app)["'][^>]*>/i.exec(html);
  return !root || /^\s*<\/div>/i.test(html.slice(root.index + root[0].length));
}

function syntheticData(url, wrapped) {
  if (/\/(?:me|session|profile|account|user)\/?$/i.test(url.pathname)) return null;
  if (!wrapped) return [];
  const payload = { items: [], data: [], rows: [], records: [], entries: [], results: [], count: 0, total: 0, ok: true };
  const name = url.pathname.split("/").filter(Boolean).pop();
  if (/^[a-zA-Z][\w-]{0,60}$/.test(name) && !(name in payload)) payload[name] = [];
  return payload;
}

async function attempt(browser, state, wrapped) {
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false, viewport: { width: 1280, height: 800 } });
  let failed = false;
  let missingScript = false;
  delete evidence.projectCover;
  try {
    // Leave dev-server sockets mocked, without opening a connection or
    // triggering the client's reconnect/reload logic by closing them.
    await context.routeWebSocket("**/*", () => {});
    await context.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== previewUrl || url.username || url.password || !["GET", "HEAD"].includes(req.method())) return route.abort();
      const kind = req.resourceType();
      // Client-side lists see a synthetic empty response. No request goes
      // to an app API, including endpoints that don't use an /api prefix.
      if (kind === "fetch" || kind === "xhr") {
        const json = syntheticData(url, wrapped);
        if (json !== null) state.synthetic = true;
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(json) });
      }
      // Next's image optimizer can proxy arbitrary URLs. Read only the
      // underlying local static asset without contacting the optimizer.
      let asset = url;
      if (kind === "image" && url.pathname === "/_next/image") {
        const src = url.searchParams.get("url");
        if (!src || !/^\/[^/\\]/.test(src)) return route.abort();
        asset = new URL(src, previewUrl);
        if (asset.origin !== previewUrl) return route.abort();
      }
      if (!staticResource(asset, kind)) return route.abort();
      // continue() would let a local endpoint redirect to another origin.
      try {
        const response = await route.fetch({ url: asset.href, maxRedirects: 0, timeout: 3500 });
        if (response.status() === 200 && (kind !== "document" || await staticDocument(response))) return await route.fulfill({ response });
      } catch {}
      await route.abort().catch(() => {});
    });
    const page = await context.newPage();
    page.on("pageerror", () => { failed = true; });
    page.on("requestfailed", req => {
      if (req.resourceType() === "script" && new URL(req.url()).origin === previewUrl) missingScript = true;
    });
    stage = "document";
    const response = await page.goto(previewUrl, { waitUntil: "domcontentloaded", timeout: 5000 });
    if (response?.status() !== 200) return;
    stage = "not-ready";
    await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
    if (failed || missingScript) return;
    await page.waitForFunction(ready, null, { timeout: 2000, polling: 200 });
    if (failed || missingScript) return;
    stage = "screenshot";
    await captureProjectCover(page, null, true);
    if (failed || missingScript || !evidence.projectCover || !(await page.evaluate(ready))) return;
    stage = "blank";
    const blank = await context.newPage();
    if (await blank.evaluate(hasLayout, evidence.projectCover) && !failed && !missingScript) return evidence.projectCover;
  } finally {
    if (missingScript) stage = "assets";
    else if (failed) stage = "page-error";
    await context.close();
  }
}

async function run() {
  const root = require("node:child_process").execFileSync("npm", ["root", "-g"], { encoding: "utf8", timeout: 2000 }).trim();
  const { chromium } = require(root + "/playwright-core");
  const browser = await chromium.launch({
    executablePath: process.env.ATOMS_CHROMIUM_PATH || "/usr/bin/chromium",
    headless: true, timeout: 3500, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  try {
    const state = { synthetic: false };
    const image = await attempt(browser, state, false).catch(() => null);
    if (image || !state.synthetic || !["page-error", "not-ready"].includes(stage)) return image;
    return await attempt(browser, state, true);
  } finally {
    await browser.close();
  }
}
run().catch(() => null).then(image => process.stdout.write(image || "COVER_STAGE:" + stage));
ATOMS_LIVE_COVER`;

const failureStages = new Set(["browser", "document", "assets", "page-error", "not-ready", "screenshot", "blank"]);

export async function captureLiveCover(sandbox: Sandbox, previewUrl: string, onStage?: (stage: string) => void): Promise<string | null> {
  const finish = (stage: string, image: string | null = null) => {
    try { onStage?.(stage); } catch { /* Diagnostics are optional. */ }
    return image;
  };
  try {
    if (!URL.canParse(previewUrl) || new URL(previewUrl).href !== "https://" + sandbox.getHost(3000) + "/") return finish("url-mismatch");
    const result = await sandbox.commands.run(COMMAND, { timeoutMs: 26_000, requestTimeoutMs: 28_000 });
    if (result.exitCode !== 0) return finish("command");
    const failure = /^COVER_STAGE:([a-z-]+)$/.exec(result.stdout)?.[1];
    if (failure && failureStages.has(failure)) return finish(failure);
    const image = projectCoverJpeg(result.stdout);
    return image ? finish("captured", image) : finish("invalid-image");
  } catch {
    // Missing browser support or a stopped runtime must not affect preview.
    return finish("command");
  }
}
