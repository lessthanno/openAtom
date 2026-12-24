import { runInNewContext } from "node:vm";
import { PROBE_WORKSPACE_SOURCE } from "@/modules/app/browser-probe-workspace";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StudioGateService } from "@/modules/app/studio-gate.service";
import { buildStudioImplementationPrompt } from "@/modules/app/studio-implementation-prompts";
import { StudioBuildCancelledError } from "@/modules/app/studio-build-runtime.service";
import { createStudioBuildGraph, type StudioGateEvaluationContext, type WorkspaceSnapshot } from "@atoms-demo/harness";
import { createStudioServices } from "../../../helpers/studio-services";

const canonicalDatabase = readFileSync(resolve(process.cwd(), "../platform/e2b-sandbox/webapp-scaffold/backend/src/db.ts"), "utf8");
const beforeSnapshot: WorkspaceSnapshot = {
  id: "workspace:before",
  capturedAt: "2026-08-15T00:00:00.000Z",
  files: [{ path: "backend/src/db.ts", digest: "db-before", size: canonicalDatabase.length, text: canonicalDatabase }],
};
const afterSnapshot: WorkspaceSnapshot = {
  id: "workspace:after",
  capturedAt: "2026-08-15T00:00:01.000Z",
  files: [
    { path: "backend/src/db.ts", digest: "db-after", size: canonicalDatabase.length, text: canonicalDatabase },
    {
      path: "backend/src/routes.ts",
      digest: "route",
      size: 100,
      text: 'app.get("/api/interviews", async (c) => c.json([])); app.post("/api/interviews", async (c) => { const db = await getDb(); return c.json(db); });',
    },
  ],
};
const passingPersistenceEvidence = `ATOMS_DELIVERY_EVIDENCE=${Buffer.from(
  JSON.stringify({
    version: 1,
    previewUrl: "https://preview.example",
    documentStatus: 200,
    visibleTextLength: 20,
    bodyWidth: 1280,
    bodyHeight: 720,
    mainVisibleTextLength: 20,
    mainWidth: 1100,
    mainHeight: 600,
    hydrated: true,
    stuckLoading: [],
    consoleErrors: [],
    pageErrors: [],
    requestFailures: [],
    badResponses: [],
    manifestFound: true,
    manifestError: null,
    interactions: [],
    persistence: [{ name: "save-interview", ok: true }],
    downloads: [],
  })
).toString("base64url")}`;
const passingBrowserEvidence = passingPersistenceEvidence.replace('"persistence":[{"name":"save-interview","ok":true}]', '"persistence":[]');

function graph(withBackendData: boolean) {
  return createStudioBuildGraph({
    intent: "Persist interviews",
    productType: "web",
    changeMode: "create",
    roster: [
      { personaKey: "planner", mission: "Plan" },
      { personaKey: "frontend", mission: "Build UI" },
      ...(withBackendData ? ([{ personaKey: "backend-data", mission: "Build persistence" }] as const) : []),
      { personaKey: "verifier", mission: "Verify" },
    ],
    constraints: [],
    acceptanceCriteria: [],
    riskFlags: [],
  });
}

function context(withBackendData: boolean): StudioGateEvaluationContext {
  return {
    executionId: "exec_1",
    gate: "database",
    graph: graph(withBackendData),
    artifacts: [],
    beforeSnapshot,
    afterSnapshot,
    fileDiff: [],
  };
}

function service() {
  return createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never);
}

const session = { workDir: "/home/user/app", previewUrl: "https://preview.example", deployedUrl: undefined } as never;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Studio database completion gate", () => {
  it("surfaces a closed Preview port as a recoverable sandbox lifecycle failure", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "CLOSED\n", stderr: "" });

    await expect((service() as any).evaluateStudioBuildGate(context(true), { commands: { run } }, session, "persist interviews")).rejects.toThrow(
      "Preview is not ready"
    );
  });

  it("fails closed when backend-data has no mutating PGlite business route", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "" });

    await expect((service() as any).evaluateStudioBuildGate(context(true), { commands: { run } }, session, "persist interviews")).resolves.toMatchObject({
      status: "failed",
      evidence: [expect.stringContaining("Database gate found no mutating business API route")],
    });
  });

  it.each(["same", "snapshot", "execution", "sandbox", "failed"])("pairs full browser proof only within a successful pass: %s", async (change) => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: change === "failed" ? 1 : 0, stdout: passingPersistenceEvidence, stderr: "" });

    const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: "" });
    if (change === "failed") run.mockResolvedValueOnce(ok(passingPersistenceEvidence));
    run.mockResolvedValueOnce(ok("OPEN\n"))
      .mockResolvedValueOnce(ok("__ATOMS_HTTP_STATUS__=200\n<html>ready</html>"))
      .mockResolvedValueOnce(ok("")).mockResolvedValueOnce(ok(passingPersistenceEvidence));
    const gates = new StudioGateService();
    const assets = vi.spyOn(gates as any, "verifyPublicPreviewAssets").mockResolvedValue([]);
    const sandbox = { commands: { run } } as never;
    const input = context(true);
    const pair = {};
    const verify = (target: typeof sandbox) =>
      gates.evaluateStudioBuildGate(input, target, session, "persist interviews", undefined, vi.fn(), pair);
    expect((await verify(sandbox)).status).toBe("passed");
    expect(run.mock.calls[5][0]).toContain("--project-cover");
    expect(run.mock.calls[5][0]).not.toContain("persistence-only");
    const before = run.mock.calls.length;
    input.gate = "browser";
    if (change === "snapshot") input.afterSnapshot = { ...afterSnapshot };
    if (change === "execution") input.executionId = "new";
    expect((await verify(change === "sandbox" ? { commands: { run } } as never : sandbox)).status).toBe("passed");
    expect(assets).toHaveBeenCalledOnce();
    expect(run.mock.calls.length - before).toBe(change === "same" ? 3 : 4);
  });

  it("accepts database structure only with mutating SQL route, HTTP evidence, and PGlite storage", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: passingPersistenceEvidence, stderr: "" });

    const result = await (service() as any).evaluateStudioBuildGate(context(true), { commands: { run } }, session, "persist interviews");

    expect(result.status).toBe("passed");
    expect(result.evidence[0]).toContain("backend/src/routes.ts");
    expect(result.evidence[1]).toContain("data remained");
    expect(run).toHaveBeenCalledTimes(6);
    expect(run.mock.calls[5]?.[0]).toContain("persistence-only");
    expect(run.mock.calls.map(([command]) => String(command))).not.toContain("test -d pgdata");
  });

  it("does not issue a false-failing GET against a POST-only mutation route", async () => {
    const postOnlyContext = context(true);
    postOnlyContext.afterSnapshot = {
      ...afterSnapshot,
      files: afterSnapshot.files.map((file) =>
        file.path === "backend/src/routes.ts"
          ? { ...file, text: 'app.post("/api/interviews", async (c) => { const db = await getDb(); return c.json(db); });' }
          : file
      ),
    };
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: passingPersistenceEvidence, stderr: "" });

    const result = await (service() as any).evaluateStudioBuildGate(postOnlyContext, { commands: { run } }, session, "persist interviews");

    expect(result.status).toBe("passed");
    expect(result.evidence[1]).toContain("data remained");
    expect(run).toHaveBeenCalledTimes(6);
    expect(run.mock.calls[5]?.[0]).toContain("persistence-only");
    expect(run.mock.calls.map(([command]) => String(command))).not.toContain("test -d pgdata");
  });

  it("marks database not applicable only when backend-data was not selected", async () => {
    const run = vi.fn();
    await expect((service() as any).evaluateStudioBuildGate(context(false), { commands: { run } }, session, "static landing page")).resolves.toMatchObject({
      status: "not_applicable",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("rechecks persistence after a layout repair without a successful baseline", async () => {
    const run = vi.fn().mockResolvedValue({ exitCode: 1, stdout: "", stderr: "no baseline" });
    const input = context(true);
    const result = await service().evaluateStudioBuildGate(input, { commands: { run } } as never, session as never, "Fix the layout");
    expect(result.status).toBe("failed");
    expect(run).toHaveBeenCalled();
    expect(result.evidence.join(" ")).not.toContain("reused");
  });

  it("rejects a generated database layer that does not preserve the canonical process singleton", async () => {
    const run = vi.fn().mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "duplicate PGlite initializer: lib/migrations.ts" });

    const result = await (service() as any).evaluateStudioBuildGate(context(true), { commands: { run } }, session, "persist interviews");

    expect(result.status).toBe("failed");
    expect(result.evidence[0]).toContain("canonical process-global PGlite singleton");
    expect(result.evidence[0]).toContain("duplicate PGlite initializer");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not probe unrelated business GET routes that can surface upstream 4xx or 5xx state", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "backend/src/routes.ts\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: passingPersistenceEvidence, stderr: "" });

    const result = await (service() as any).evaluateStudioBuildGate(context(true), { commands: { run } }, session, "persist interviews");

    expect(result.status).toBe("passed");
    const curlCommands = run.mock.calls.map(([command]) => String(command)).filter((command) => command.includes("curl"));
    expect(curlCommands).toEqual([expect.stringContaining("http://localhost:3000/")]);
    expect(curlCommands.join("\n")).not.toContain("/api/interviews");
    expect(run).toHaveBeenCalledTimes(6);
    expect(run.mock.calls[5]?.[0]).toContain("persistence-only");
    expect(run.mock.calls.map(([command]) => String(command))).not.toContain("test -d pgdata");
  });
});

describe("Studio browser completion gate", () => {
  it("surfaces a closed Preview port as a recoverable sandbox lifecycle failure", async () => {
    const browserContext = context(false);
    browserContext.gate = "browser";
    const run = vi.fn().mockResolvedValueOnce({ exitCode: 0, stdout: "CLOSED\n", stderr: "" });

    await expect((service() as any).evaluateStudioBuildGate(browserContext, { commands: { run } }, session, "static landing page")).rejects.toThrow(
      "Preview is not ready"
    );
  });

  it("stops an in-flight browser probe promptly when the Studio turn is cancelled", async () => {
    vi.useFakeTimers();
    const browserContext = context(false);
    browserContext.gate = "browser";
    let cancelled = false;
    let browserProbeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      browserProbeStarted = resolve;
    });
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockImplementationOnce(
        () =>
          new Promise(() => {
            browserProbeStarted();
          })
      );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        String(url).includes("/_next/")
          ? new Response("script", { status: 200 })
          : new Response('<script src="/_next/static/chunks/app.js"></script>', { status: 200 })
      )
    );

    const evaluation = (service() as any).evaluateStudioBuildGate(browserContext, { commands: { run } }, session, "static landing page", () => cancelled);
    const outcomePromise = evaluation.then(
      () => "completed",
      (error: unknown) => error
    );
    await started;
    cancelled = true;
    await vi.advanceTimersByTimeAsync(250);

    const outcome = await outcomePromise;
    expect(outcome).toBeInstanceOf(StudioBuildCancelledError);
    expect(run.mock.calls.filter(([command]) => String(command).includes("browser-delivery-gate.mjs") && !String(command).includes("pkill"))).toHaveLength(1);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not start another public Preview retry after cancellation", async () => {
    const browserContext = context(false);
    browserContext.gate = "browser";
    let cancelled = false;
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" });
    const fetchMock = vi.fn(async () => {
      cancelled = true;
      return new Response("starting", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      (service() as any).evaluateStudioBuildGate(browserContext, { commands: { run } }, session, "static landing page", () => cancelled)
    ).rejects.toBeInstanceOf(StudioBuildCancelledError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });

  it("retries transient public Preview health before declaring a visible app failed", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void) => {
      callback();
      return 0;
    }) as typeof setTimeout);
    const browserContext = context(false);
    browserContext.gate = "browser";
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: passingBrowserEvidence, stderr: "" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("starting", { status: 503 }))
      .mockResolvedValueOnce(new Response('<script src="/_next/static/chunks/app.js"></script>', { status: 200 }))
      .mockResolvedValueOnce(new Response("script", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await (service() as any).evaluateStudioBuildGate(browserContext, { commands: { run } }, session, "static landing page");

    expect(result.status).toBe("passed");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(run).toHaveBeenCalledTimes(4);
    timer.mockRestore();
    vi.unstubAllGlobals();
  });

  it("retries a transient delivery startup failure after preview health is confirmed", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void) => {
      callback();
      return 0;
    }) as typeof setTimeout);
    const browserContext = context(false);
    browserContext.gate = "browser";
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "chromium navigation timed out" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: passingBrowserEvidence, stderr: "" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        String(url).includes("/_next/")
          ? new Response("script", { status: 200 })
          : new Response('<script src="/_next/static/chunks/app.js"></script>', { status: 200 })
      )
    );

    const result = await (service() as any).evaluateStudioBuildGate(browserContext, { commands: { run } }, session, "static landing page");

    expect(result.status).toBe("passed");
    expect(run).toHaveBeenCalledTimes(5);
    timer.mockRestore();
    vi.unstubAllGlobals();
  });

  it("fails an iterate browser gate when the current persistence probe fails", async () => {
    const decoded = JSON.parse(Buffer.from(passingPersistenceEvidence.split("=")[1], "base64url").toString());
    decoded.persistence = [{ name: "save-snapshot-button", ok: false, detail: "read failed" }];
    const failingPersistenceEvidence = "ATOMS_DELIVERY_EVIDENCE=" + Buffer.from(JSON.stringify(decoded)).toString("base64url");
    const browserContext = context(true);
    browserContext.gate = "browser";
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "OPEN\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 1, stdout: failingPersistenceEvidence, stderr: "" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        String(url).includes("/_next/")
          ? new Response("script", { status: 200 })
          : new Response('<script src="/_next/static/chunks/app.js"></script>', { status: 200 })
      )
    );

    const result = await (service() as any).evaluateStudioBuildGate(browserContext, { commands: { run } }, session, "Fix the layout");
    expect(result.status).toBe("failed");
    expect(result.evidence.join(" ")).toContain("save-snapshot-button");
    vi.unstubAllGlobals();
  });
});

describe("legacy Next App Router verification", () => {
  function legacyContext() {
    const input = context(true);
    const files = Object.entries({
      "package.json": JSON.stringify({ dependencies: { next: "16.2.6" } }),
      "lib/db.ts": canonicalDatabase,
      "app/page.tsx": "export default function Page() { return <main><button>Open</button></main> }",
      "app/layout.tsx": "export default function Layout({children}) { return <html><body>{children}</body></html> }",
      "app/api/items/route.ts": "export async function POST() { const db = await getDb(); }",
    }).map(([path, text]) => ({ path, text, digest: path, size: text.length }));
    input.beforeSnapshot = { ...beforeSnapshot, files };
    input.afterSnapshot = { ...afterSnapshot, files: files.map(file => ({ ...file })) };
    return input;
  }

  it.each([["16.2.6", true], ["15.4.0", false]] as const)("launches Next %s in the isolated directory on its own port", (version, webpack) => {
    const fragment = PROBE_WORKSPACE_SOURCE.slice(PROBE_WORKSPACE_SOURCE.indexOf("  const legacy ="), PROBE_WORKSPACE_SOURCE.indexOf("  const child = spawn"));
    const args = runInNewContext(fragment + "\nargs", {
      dir: "/tmp/probe", port: 42001, path: { join: (...parts: string[]) => parts.join("/") },
      existsSync: (path: string) => !path.endsWith("vite.config.ts"),
      readFileSync: () => JSON.stringify({ version, dependencies: { next: version } }),
    });
    expect(args).toEqual(["/tmp/probe/node_modules/next/dist/bin/next", "dev", ...(webpack ? ["--webpack"] : []), "-H", "127.0.0.1", "-p", "42001"]);
    expect(PROBE_WORKSPACE_SOURCE).toContain('DATABASE_URL: "pglite://" + path.join(dir, "pgdata")');
  });

  it("uses the original Next project when editing a title", () => {
    const prompt = buildStudioImplementationPrompt({
      legacyNext: true, lastImplSummary: "", persistenceRequired: false, directPatchMode: true, isBugFixIteration: false,
      messageForClaude: "", userMessage: "Rename the header", implementationContext: "",
    });
    expect(prompt).toContain("app/layout.tsx");
    expect(prompt).toContain("Rename the header");
    expect(prompt).not.toContain("frontend/src/App.tsx");
  });

  it("requires a live mutation route and isolated persistence proof even for a rename", async () => {
    const run = vi.fn();
    for (const stdout of ["app/api/items/route.ts", "app/api/items/route.ts", "OPEN", "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", "", passingPersistenceEvidence]) {
      run.mockResolvedValueOnce({ exitCode: 0, stdout, stderr: "" });
    }
    const result = await new StudioGateService().evaluateStudioBuildGate(legacyContext(), { commands: { run } } as never, session, "Rename heading");
    expect(result.status).toBe("passed");
    expect(run.mock.calls[0][0]).toContain("lib/db.ts");
    expect(run.mock.calls[1][0]).toContain("POST|PUT|PATCH|DELETE");
    expect(run.mock.calls[5][0]).toContain("persistence-only");
  });

  it("rejects database edits outside the migration contract", async () => {
    const input = legacyContext();
    input.afterSnapshot.files.find(file => file.path === "lib/db.ts")!.text += "\nextra()";
    const result = await new StudioGateService().evaluateStudioBuildGate(input, {} as never, session, "Rename heading");
    expect(result.status).toBe("failed");
    expect(result.evidence.join(" ")).toContain("lib/db.ts changed outside");
  });

  it("checks Next page visibility and scans app CSS instead of Vite paths", async () => {
    const gates = new StudioGateService();
    vi.spyOn(gates as any, "verifyPublicPreviewAssets").mockResolvedValue([]);
    const run = vi.fn(async (command: string) => ({
      exitCode: 0, stderr: "", stdout: command.startsWith("curl") ? "200" : command.includes("find app components lib") ? "app/page.tsx" : "",
    }));
    const read = async (path: string) => path.endsWith("app/page.tsx") ? 'if (!mounted) return <div className="invisible min-h-screen"/>' : "<main>Home</main>";
    const result = await gates.verifyGeneratedAppRender({ commands: { run }, files: { read } } as never, session, true);
    expect(run.mock.calls.some(([command]) => command.includes('root / "app"'))).toBe(true);
    expect(result.issues.join(" ")).toContain("app/page.tsx");
  });

  it("checks interaction coverage for app/page.tsx", async () => {
    const input = legacyContext();
    input.gate = "browser";
    const gates = new StudioGateService();
    vi.spyOn(gates as any, "verifyPublicPreviewAssets").mockResolvedValue([]);
    const run = vi.fn();
    for (const stdout of ["OPEN", "__ATOMS_HTTP_STATUS__=200\n<html>ready</html>", "", passingPersistenceEvidence]) {
      run.mockResolvedValueOnce({ exitCode: 0, stdout, stderr: "" });
    }
    const result = await gates.evaluateStudioBuildGate(input, { commands: { run } } as never, session, "Rename heading");
    expect(result.status).toBe("failed");
    expect(result.evidence.join(" ")).toContain("no passing interaction probe");
  });
});
