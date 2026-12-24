import { describe, expect, it } from "vitest";
import { resolveStudioBackTarget, STUDIO_BACK_FALLBACK_HREF } from "@/lib/studioBack";

const editorPath = "/studio/app/81916ba870bd/editor";

describe("resolveStudioBackTarget", () => {
  it("uses browser history when Next.js has a previous in-app entry", () => {
    expect(
      resolveStudioBackTarget({
        historyIdx: 2,
        historyLength: 3,
        currentPathname: editorPath,
        origin: "http://localhost:3500",
      })
    ).toEqual({ kind: "history" });
  });

  it("falls back to history.length when the router idx is missing", () => {
    expect(
      resolveStudioBackTarget({
        historyLength: 2,
        currentPathname: editorPath,
        origin: "http://localhost:3500",
      })
    ).toEqual({ kind: "history" });
  });

  it("uses a same-origin referrer when this tab has no previous history", () => {
    expect(
      resolveStudioBackTarget({
        historyIdx: 0,
        historyLength: 1,
        currentPathname: editorPath,
        referrer: "http://localhost:3500/use-cases",
        origin: "http://localhost:3500",
      })
    ).toEqual({ kind: "href", href: "/use-cases" });
  });

  it("strips Next.js basePath from a same-origin referrer", () => {
    expect(
      resolveStudioBackTarget({
        historyIdx: 0,
        historyLength: 1,
        currentPathname: "/g/atoms/studio/app/81916ba870bd/editor",
        referrer: "http://localhost:3500/g/atoms/apps",
        origin: "http://localhost:3500",
        basePath: "/g/atoms",
      })
    ).toEqual({ kind: "href", href: "/apps" });
  });

  it("does not follow an off-origin referrer or another editor session", () => {
    expect(
      resolveStudioBackTarget({
        historyIdx: 0,
        historyLength: 1,
        currentPathname: editorPath,
        referrer: "https://evil.example/apps",
        origin: "http://localhost:3500",
      })
    ).toEqual({ kind: "href", href: STUDIO_BACK_FALLBACK_HREF });

    expect(
      resolveStudioBackTarget({
        historyIdx: 0,
        historyLength: 1,
        currentPathname: editorPath,
        referrer: "http://localhost:3500/studio/app/other/editor",
        origin: "http://localhost:3500",
      })
    ).toEqual({ kind: "href", href: STUDIO_BACK_FALLBACK_HREF });
  });

  it("lands on the project list when there is no in-app previous page", () => {
    expect(
      resolveStudioBackTarget({
        historyIdx: 0,
        historyLength: 1,
        currentPathname: editorPath,
        origin: "http://localhost:3500",
      })
    ).toEqual({ kind: "href", href: "/" });
  });
});
