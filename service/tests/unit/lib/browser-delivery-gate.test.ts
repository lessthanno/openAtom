import { describe, expect, it } from "vitest";

import {
  assessBrowserDeliveryEvidence,
  buildBrowserDeliveryGateCommand,
  detectBrowserDeliveryRequirements,
  parseBrowserDeliveryEvidence,
  runBrowserDeliveryPersistenceGate,
  type BrowserDeliveryEvidence,
} from "@/lib/browser-delivery-gate";
import { BROWSER_DELIVERY_GATE_SOURCE } from "@/modules/app/browser-delivery-gate-source";
import { isTransientPreviewDeliveryFailure } from "@/modules/app/turn/preview-probe";

function passingEvidence(overrides: Partial<BrowserDeliveryEvidence> = {}): BrowserDeliveryEvidence {
  return {
    version: 1,
    previewUrl: "https://preview.example.test/",
    documentStatus: 200,
    visibleTextLength: 42,
    bodyWidth: 1280,
    bodyHeight: 720,
    mainVisibleTextLength: 24,
    mainWidth: 1100,
    mainHeight: 600,
    hydrated: true,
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
    ...overrides,
  };
}

describe("delivery retry classification", () => {
  it("sends a malformed or absent manifest straight to repair even when the main landmark is absent", () => {
    const result = { ok: false, issues: ["No passing interaction probe in .atoms-delivery.json."] };
    const shell = passingEvidence({ mainWidth: 0, mainVisibleTextLength: 0 });
    expect(isTransientPreviewDeliveryFailure({ ...result, evidence: shell })).toBe(false);
    expect(isTransientPreviewDeliveryFailure({ ...result, evidence: { ...shell, manifestFound: true, manifestError: "version must be 1" } })).toBe(false);
    expect(isTransientPreviewDeliveryFailure({ ok: false, issues: ["Browser rendered only an application shell"], evidence: shell })).toBe(true);
  });
});

describe("detectBrowserDeliveryRequirements", () => {
  it("requires declared probes for interactive, persistent, and download capabilities", () => {
    const requirements = detectBrowserDeliveryRequirements({
      "app/page.tsx": `
        "use client";
        export default function Page() {
          async function save() {
            await fetch("/api/notes", { method: "POST", body: JSON.stringify({ title }) });
          }
          function download() {
            const url = URL.createObjectURL(new Blob(["title\\nhello"], { type: "text/csv" }));
            return <a href={url} download="notes.csv">Export CSV</a>;
          }
          return <button onClick={save}>Save note</button>;
        }
      `,
      "backend/src/routes.ts": `app.post("/api/notes", (c) => c.json({ ok: true }));`,
    });

    expect(requirements).toEqual({ interaction: true, persistence: true, download: true });
  });

  it("does not require capability probes for a static server-rendered page", () => {
    expect(
      detectBrowserDeliveryRequirements({
        "app/page.tsx": `export default function Page() { return <main><h1>Read-only report</h1></main>; }`,
      })
    ).toEqual({ interaction: false, persistence: false, download: false });
  });
});

describe("browser delivery evidence", () => {
  it("does not ignore a real aborted save while verifying progress", () => {
    const report = assessBrowserDeliveryEvidence(
      passingEvidence({ requestFailures: ["fetch PUT /api/save -> net::ERR_ABORTED"] }),
      { interaction: false, persistence: false, download: false }
    );
    expect(report.ok).toBe(false);
    expect(report.issues.join(" ")).toContain("ERR_ABORTED");
  });

  it("captures typed document, script, stylesheet, fetch, and XHR failures across origins", () => {
    expect(BROWSER_DELIVERY_GATE_SOURCE).toContain('["document", "script", "stylesheet", "fetch", "xhr"]');
    expect(BROWSER_DELIVERY_GATE_SOURCE).not.toContain("startsWith(ownOrigin)");
  });

  it("accepts a hydrated visible page with successful required probes", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        manifestFound: true,
        interactions: [{ name: "open-editor", ok: true }],
        persistence: [{ name: "save-note", ok: true }],
        downloads: [{ name: "export-notes", ok: true, filename: "notes.csv", bytes: 32 }],
      }),
      { interaction: true, persistence: true, download: true }
    );

    expect(result).toEqual({ ok: true, issues: [] });
  });

  it("accepts a compact app whose visible main content is shorter than an arbitrary copy threshold", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        mainVisibleTextLength: 8,
        manifestFound: true,
        interactions: [{ name: "increment-counter", ok: true }],
      }),
      { interaction: true, persistence: false, download: false }
    );

    expect(result).toEqual({ ok: true, issues: [] });
  });

  it("fails closed for inert hydration, runtime errors, stuck loading, and missing declared probes", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        hydrated: false,
        stuckLoading: ["Loading…"],
        consoleErrors: ["Hydration failed because the server rendered HTML didn't match"],
        badResponses: ["script GET /_next/static/chunks/app.js -> 500"],
      }),
      { interaction: true, persistence: true, download: true }
    );

    expect(result.ok).toBe(false);
    expect(result.issues.join("\n")).toContain("did not hydrate");
    expect(result.issues.join("\n")).toContain("Loading…");
    expect(result.issues.join("\n")).toContain("Hydration failed");
    expect(result.issues.join("\n")).toContain("script GET /_next/static/chunks/app.js -> 500");
    expect(result.issues.join("\n")).toContain("interaction probe");
    expect(result.issues.join("\n")).toContain("persistence probe");
    expect(result.issues.join("\n")).toContain("download probe");
  });

  it("keeps passive fetch and XHR data errors visible in the generated app without failing platform delivery", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        consoleErrors: [
          "Failed to load resource: the server responded with a status of 429 (Too Many Requests)",
          "Failed to load resource: the server responded with a status of 503 (Service Unavailable)",
        ],
        requestFailures: ["fetch GET /api/price -> net::ERR_CONNECTION_RESET"],
        badResponses: ["fetch GET /api/price -> 429", "xhr GET /api/history -> 503"],
      }),
      { interaction: false, persistence: false, download: false }
    );

    expect(result).toEqual({ ok: true, issues: [] });
  });

  it("still blocks document, script, stylesheet, hydration, and page runtime failures", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        hydrated: false,
        consoleErrors: ["Hydration failed because the server rendered HTML didn't match"],
        pageErrors: ["ReferenceError: dashboard is not defined"],
        requestFailures: ["stylesheet GET /styles.css -> net::ERR_FAILED"],
        badResponses: ["document GET / -> 500", "script GET /_next/static/chunks/app.js -> 404"],
      }),
      { interaction: false, persistence: false, download: false }
    );

    expect(result.ok).toBe(false);
    expect(result.issues.join("\n")).toContain("did not hydrate");
    expect(result.issues.join("\n")).toContain("Hydration failed");
    expect(result.issues.join("\n")).toContain("ReferenceError");
    expect(result.issues.join("\n")).toContain("stylesheet GET /styles.css");
    expect(result.issues.join("\n")).toContain("document GET / -> 500");
    expect(result.issues.join("\n")).toContain("script GET /_next/static/chunks/app.js -> 404");
  });

  it("still blocks cross-origin script and stylesheet failures", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        requestFailures: ["stylesheet GET /theme.css -> net::ERR_FAILED"],
        badResponses: ["script GET /widget.js -> 503"],
      }),
      { interaction: false, persistence: false, download: false }
    );

    expect(result.ok).toBe(false);
    expect(result.issues.join("\n")).toContain("stylesheet GET /theme.css");
    expect(result.issues.join("\n")).toContain("script GET /widget.js -> 503");
  });

  it("fails closed when navigation and controls render without meaningful main content", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        visibleTextLength: 56,
        mainVisibleTextLength: 0,
        mainWidth: 1200,
        mainHeight: 0,
        manifestFound: true,
        persistence: [{ name: "save-asset", ok: true }],
        downloads: [{ name: "export-csv", ok: true, filename: "assets.csv", bytes: 245 }],
      }),
      { interaction: true, persistence: true, download: true }
    );

    expect(result.ok).toBe(false);
    expect(result.issues).toContain("Browser rendered only an application shell; the main content region was missing, empty, or zero-sized.");
  });

  it("rejects failed declared probes even on an unrelated change", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        manifestFound: true,
        interactions: [{ name: "open-gold-tab", ok: true }],
        persistence: [{ name: "save-snapshot-button", ok: false, detail: "Need to click the refresh-button under the BTC tab first" }],
      }),
      { interaction: true, persistence: false, download: false }
    );

    expect(result.ok).toBe(false);
    expect(result.issues.join("\n")).toContain("save-snapshot-button");
  });

  it("still fails declared persistence probes when this turn requires persistence", () => {
    const result = assessBrowserDeliveryEvidence(
      passingEvidence({
        manifestFound: true,
        persistence: [{ name: "save-snapshot-button", ok: false, detail: "Need to click the refresh-button under the BTC tab first" }],
      }),
      { interaction: false, persistence: true, download: false }
    );

    expect(result.ok).toBe(false);
    expect(result.issues.join("\n")).toContain("save-snapshot-button");
  });

  it("extracts encoded evidence without trusting surrounding process output", () => {
    const evidence = passingEvidence();
    const encoded = Buffer.from(JSON.stringify(evidence)).toString("base64url");

    expect(parseBrowserDeliveryEvidence(`chromium warning\nATOMS_DELIVERY_EVIDENCE=${encoded}\n`)).toEqual(evidence);
    expect(() => parseBrowserDeliveryEvidence("chromium exited")).toThrow("did not emit evidence");
  });

  it("builds a fixed platform-owned runner command without interpolating shell syntax", () => {
    expect(buildBrowserDeliveryGateCommand("https://preview.example.test/path?a=1&b=2")).toBe(
      "node '/home/user/.atoms/browser-delivery-gate.mjs' 'https://preview.example.test/path?a=1&b=2' '/home/user/app/.atoms-delivery.json' 'all'"
    );
  });

  it("runs a persistence-only manifest proof for the database gate", async () => {
    const evidence = passingEvidence({ manifestFound: true, persistence: [{ name: "save-note", ok: true }] });
    const execute = async (command: string) => {
      expect(command).toContain("'persistence-only'");
      return { exitCode: 0, stdout: `ATOMS_DELIVERY_EVIDENCE=${Buffer.from(JSON.stringify(evidence)).toString("base64url")}`, stderr: "" };
    };

    await expect(runBrowserDeliveryPersistenceGate({ previewUrl: evidence.previewUrl, execute })).resolves.toMatchObject({ ok: true });
  });
});

it("requires fresh browser interactions even when a previous persistence probe is available", async () => {
  const previousPersistence = [{ name: "save", ok: true }];
  const test = async (ok: boolean, manifestFound: boolean) => runBrowserDeliveryPersistenceGate({
    previewUrl: "https://preview.example.test/", includeInteractions: true, previousPersistence,
    execute: async command => {
      expect(command).toContain("interactions-only");
      const evidence = passingEvidence({ manifestFound, interactions: [{ name: "click", ok }], reusedPersistence: true });
      return { exitCode: 0, stdout: "ATOMS_DELIVERY_EVIDENCE=" + Buffer.from(JSON.stringify(evidence)).toString("base64url"), stderr: "" };
    },
  });
  expect((await test(true, true)).evidence?.persistence).toEqual(previousPersistence);
  expect((await test(false, true)).ok).toBe(false);
  expect((await test(true, false)).ok).toBe(false);
});

it("rejects a high-score-only proof even with valid database and reload checks", () => {
  const requirements = { interaction: true, persistence: true, restoreAfterReload: true, restoreBoard: true, download: false };
  const result = (restoredBoard?: boolean) => assessBrowserDeliveryEvidence(passingEvidence({
    manifestFound: true, interactions: [{ name: "score", ok: true, restoredAfterReload: true, restoredBoard }],
    persistence: [{ name: "save", ok: true }],
  }), requirements);
  expect(result().issues.join(" ")).toContain("restoreBoard");
  expect(result(true).ok).toBe(true);
});

it("requires changed progress to survive a reload independently of ordinary interactions and database checks", () => {
  const required = { interaction: true, persistence: true, restoreAfterReload: true, download: false };
  const proof = { manifestFound: true, persistence: [{ name: "write-read", ok: true }] };
  const check = (ok: boolean, restoredAfterReload?: boolean) => assessBrowserDeliveryEvidence(
    passingEvidence({ ...proof, interactions: [{ name: "resume", ok, restoredAfterReload }] }), required);
  expect(check(true).issues.join(" ")).toContain("restoreAfterReload");
  expect(check(false, true).ok).toBe(false);
  expect(check(true, true).ok).toBe(true);
  expect(assessBrowserDeliveryEvidence(passingEvidence({
    manifestFound: true, interactions: [{ name: "resume", ok: true, restoredAfterReload: true }]
  }), required).ok).toBe(false);
});
