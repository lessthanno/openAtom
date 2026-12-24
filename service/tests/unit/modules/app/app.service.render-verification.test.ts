import { afterEach, describe, expect, it, vi } from "vitest";

import { createStudioServices } from "../../../helpers/studio-services";

function service() {
  return createStudioServices({} as never, {} as never, {} as never, {} as never, { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generated app render verification", () => {
  it("does not convert a rendered business-data API 429 into an Atoms platform build failure", async () => {
    const appService = service();
    vi.spyOn(appService as any, "verifyPublicPreviewAssets").mockResolvedValue([]);

    const commandRun = vi.fn(async (command: string) => {
      if (command.includes("curl -sS -o /tmp/atoms-verify.html")) return { exitCode: 0, stdout: "200", stderr: "" };
      if (command.includes("find frontend backend")) {
        return { exitCode: 0, stdout: "frontend/src/App.tsx\nbackend/src/routes.ts\n", stderr: "" };
      }
      if (command.includes("atoms-api-check")) {
        return { exitCode: 0, stdout: "/api/btc-price -> 429\nrate limited", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const sourceByPath: Record<string, string> = {
      "frontend/src/App.tsx": `export default function App() { fetch("/api/btc-price"); return <main>Bitcoin price</main>; }`,
      "backend/src/routes.ts": `app.get("/api/btc-price", (c) => c.json({ error: "rate limited" }, 429));`,
    };
    const sandbox = {
      commands: { run: commandRun },
      files: {
        read: vi.fn(async (path: string) =>
          path === "/tmp/atoms-verify.html"
            ? "<main>CoinGecko API error: 429 <button>Try again</button></main>"
            : (sourceByPath[path.replace("/home/user/app/", "")] ?? "")
        ),
      },
    };

    const result = await (appService as any).verifyGeneratedAppRender(sandbox, {
      workDir: "/home/user/app",
      previewUrl: "https://preview.example.test",
    });

    expect(result).toEqual({ ok: true, issues: [] });
    expect(commandRun.mock.calls.some(([command]) => String(command).includes("atoms-api-check"))).toBe(false);
  });
});
