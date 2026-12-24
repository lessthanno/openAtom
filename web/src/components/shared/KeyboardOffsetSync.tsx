"use client";

import { useEffect } from "react";

/**
 * KeyboardOffsetSync — tracks the mobile software keyboard height and writes
 * it to the CSS variable `--keyboard-offset` on :root. Every sticky footer
 * composer (chat input, bottom nav) can then read it via:
 *
 *   padding-bottom: max(env(safe-area-inset-bottom), var(--keyboard-offset));
 *
 * so it sits above the keyboard when typing instead of hiding behind it.
 *
 * Uses the standard `visualViewport` API (Safari iOS, Chrome/Firefox Android).
 * No-op on desktop and on older browsers that lack the API — the variable
 * stays at its 0px default so layouts behave normally.
 */
export function KeyboardOffsetSync() {
  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;

    const update = () => {
      // Distance from the bottom of the layout viewport to the bottom of
      // the visual viewport. Positive iff the keyboard is taking up space.
      const offset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
      document.documentElement.style.setProperty("--keyboard-offset", `${offset}px`);
    };

    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      // Reset on unmount so SSR→CSR transitions on other pages don't inherit
      // a stale value.
      document.documentElement.style.setProperty("--keyboard-offset", "0px");
    };
  }, []);

  return null;
}
