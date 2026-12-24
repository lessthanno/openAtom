import { describe, expect, it } from "vitest";

import { extractBlockingGeneratedHtmlSignals, hasBlockingFullPageMountGate } from "@/lib/generated-app-render-check";

describe("extractBlockingGeneratedHtmlSignals", () => {
  it("does not classify a generated app business-data error as a platform render failure", () => {
    expect(
      extractBlockingGeneratedHtmlSignals(`
        <main>
          <h1>Bitcoin price</h1>
          <p>CoinGecko API error: 429</p>
          <button>Try again</button>
        </main>
      `)
    ).toEqual([]);
  });

  it("still detects Next.js build overlays and untouched scaffolds", () => {
    expect(extractBlockingGeneratedHtmlSignals(`<main><h1>Failed to compile</h1><pre>Module not found: Can't resolve 'chart.js'</pre></main>`)).toEqual([
      "Failed to compile Module not found: Can't resolve 'chart.js'",
    ]);
    expect(extractBlockingGeneratedHtmlSignals(`<main>Application error: a server-side exception has occurred</main>`)).toHaveLength(1);
  });

  it("does not treat a user app that happens to mention old orange copy as a platform failure", () => {
    expect(extractBlockingGeneratedHtmlSignals(`<main>Your blank canvas is ready. Describe a product, tool, or page.</main>`)).toEqual([]);
    expect(extractBlockingGeneratedHtmlSignals(`<main data-atoms-transient-scaffold="v1">Preparing your preview</main>`)).toHaveLength(1);
  });
});

describe("hasBlockingFullPageMountGate", () => {
  it("rejects a viewport-sized invisible page before mount", () => {
    const source = `
      const [mounted, setMounted] = useState(false);
      if (!mounted) {
        return <div style={{ minHeight: "100vh", visibility: "hidden" }} aria-hidden />;
      }
      return <main>Ready</main>;
    `;

    expect(hasBlockingFullPageMountGate(source)).toBe(true);
  });

  it("allows a same-sized placeholder for one dynamic fragment", () => {
    const source = `
      function LiveClock() {
        if (!isMounted) return <span className="invisible tabular-nums">00:00</span>;
        return <span>{time}</span>;
      }
    `;

    expect(hasBlockingFullPageMountGate(source)).toBe(false);
  });

  it("allows a visible full-page loading shell", () => {
    const source = `
      if (!hasMounted) return <main className="min-h-screen">Loading workspace…</main>;
    `;

    expect(hasBlockingFullPageMountGate(source)).toBe(false);
  });
});
