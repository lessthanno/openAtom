import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { migrateStudioScaffoldLayout } from "@/lib/studio-scaffold-layout";
import { extractBlockingGeneratedHtmlSignals } from "@/lib/generated-app-render-check";
import { meaningfulProjectName } from "@/modules/app/studio-project-title";
import { settleTurn } from "@/modules/app/turn/settle-turn";
import { endTurn } from "@/lib/session-events";
import { persistStudioTerminalEvent } from "@/modules/app/studio-build-event.repository";

vi.mock("@/lib/session-events", () => ({ endTurn: vi.fn() }));
vi.mock("@/modules/app/studio-build-event.repository", () => ({
  createPrismaStudioTerminalJournal: () => ({}),
  persistStudioTerminalEvent: vi.fn(),
}));

describe("verified drafts", () => {
  it("does not carry the page marker on the layout or tear down the starter check", async () => {
    const app = "../platform/e2b-sandbox/webapp-scaffold/frontend/";
    expect(readFileSync(app + "index.html", "utf8")).not.toContain("data-atoms-transient-scaffold");
    const layout = 'export const metadata = { title: "AI App" }; export default function RootLayout() { return <html lang="en" suppressHydrationWarning><body>{children}</body></html> }';
    const starter = readFileSync(app + "src/App.tsx", "utf8");
    const attr = ' data-atoms-transient-scaffold="v1"';
    expect(layout).not.toContain(attr);
    expect(starter).toContain(attr);
    expect(starter).toContain("ATOMS_TRANSIENT_SCAFFOLD_V1");
    let current = layout.replace("suppressHydrationWarning>", "suppressHydrationWarning" + attr + ">");
    const files = {
      read: async () => current,
      write: vi.fn(async (_path, value) => {
        current = value;
      }),
    };
    const migrate = () => migrateStudioScaffoldLayout({ files } as never, "/app");
    expect(await migrate()).toBe(true);
    expect(current).toEqual(layout);
    expect(await migrate()).toBe(false);
    current = layout.replace("<body>", '<body className="custom">').replace("suppressHydrationWarning>", "suppressHydrationWarning" + attr + ">");
    expect(await migrate()).toBe(false);
    expect(files.write).toHaveBeenCalledTimes(1);
    const real = "<body><main>Glaze log <button>Save</button></main></body>";
    expect(extractBlockingGeneratedHtmlSignals("<html" + attr + ">" + real + "</html>")[0]).toContain("app/layout.tsx");
    expect(extractBlockingGeneratedHtmlSignals("<html>" + real + "</html>")).toEqual([]);
    expect(extractBlockingGeneratedHtmlSignals("<main" + attr + ">Building</main>")[0]).toContain("frontend/src/App.tsx");
    expect(extractBlockingGeneratedHtmlSignals("<main>Failed to compile</main>")).toHaveLength(1);
  });

  it("removes stale Vite wrapper markers once without modifying app content", async () => {
    const clean = readFileSync("../platform/e2b-sandbox/webapp-scaffold/frontend/index.html","utf8");
    const warm = clean.replace("<body>", '<body data-atoms-transient-scaffold="v1">\n    <!-- ATOMS_TRANSIENT_SCAFFOLD_V1 -->');
    let current = warm;
    const index = "/app/frontend/index.html";
    const files = {
      read: async (path: string) => path === index ? current : "",
      write: vi.fn(async (path: string, value: string) => { expect(path).toBe(index); current = value; }),
    };
    const migrate = () => migrateStudioScaffoldLayout({ files } as never, "/app");
    expect(await migrate()).toBe(true);
    expect(current).toEqual(clean);
    expect(await migrate()).toBe(false);
    current = warm.replace('<div id="root">', '<div id="root">Custom content');
    expect(await migrate()).toBe(false);
    expect(files.write).toHaveBeenCalledTimes(1);
  });

  it("keeps a real project name when an autosave carries a placeholder", () => {
    expect(meaningfulProjectName("@Design Build a tiny app named Ink Bench for collectors.")).toBe("Ink Bench");
    expect(meaningfulProjectName("tiny app named Ink Bench")).toBe("Ink Bench");
    expect(meaningfulProjectName("Build a tool called “Room for Two” with timers")).toBe("Room for Two");
    expect(meaningfulProjectName("A Streetcar Named Desire")).toBe("A Streetcar Named Desire");
    expect(meaningfulProjectName("untitled", "New web chat", "Glaze log")).toBe("Glaze log");
    expect(meaningfulProjectName("Glaze log", "Untitled app")).toBe("Glaze log");
  });

  it.each([
    ["Render verification did not pass. Scaffold marker on <html>.", "verification", "app/layout.tsx"],
    ["expected text was not visible after interaction", "verification", "expected text"],
    [undefined, "snapshot", "could not be saved"],
  ] as const)("records the same failure in the journal and the stream for %s", async (error, stage, summary) => {
    vi.clearAllMocks();
    const files = [{ path: "app/page.tsx", action: "Edited", additions: 100, deletions: 3 }];
    const ctx = {
      runtimeSessionId: "test",
      turnId: "turn",
      buildSessionId: "build",
      responseLanguage: "en",
      diagnosticId: "case",
      turnStartedAt: Date.now(),
      result: { error, files, summary: "Finished!", requiresSnapshot: true },
      current: { session: null },
      terminalOutcome: { status: "completed" },
      services: { prisma: { studioBuildExecution: { findUnique: async () => null } }, log: { warn: vi.fn(), error: vi.fn() } },
    };
    await settleTurn(ctx as never);
    expect(ctx.terminalOutcome.status).toBe("failed");
    const shared = { stage, retryable: true, summary: expect.stringContaining(summary), source: { kind: "none", reason: "missing" }, diagnosticId: "case" };
    expect(endTurn).toHaveBeenCalledWith("test", expect.objectContaining({ ...shared, status: "failed", fileDiff: files }));
    expect(persistStudioTerminalEvent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        settlement: expect.objectContaining({ terminalStatus: "failed" }),
        payload: expect.objectContaining({ ...shared, terminalStatus: "failed" }),
      })
    );
  });
});
