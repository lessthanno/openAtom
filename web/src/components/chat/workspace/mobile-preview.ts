import { useLayoutEffect, useRef } from "react";

// The sandbox can be cross-origin. A full-width viewport is the default for
// documents and forms. Only opt interactive games into the portrait canvas.
export function prefersFittedPreview(prompt: string) {
  return /(?:游戏|棋盘|棋局|街机|\b(?:game|puzzle|arcade)\b)/i.test(prompt) &&
    /(?:方向键|移动|滑动|合并|重开|重新开始|计分|跳跃|操控|\b(?:swipe|move|merge|score|restart|arrow|controls?)\b)/i.test(prompt);
}

export function portraitCanvas(width: number, height: number) {
  if (!(width > 0 && width <= 641 && height > width)) return;
  // Keep the original CSS width (including its responsive breakpoints).
  // A tall phone canvas leaves room for a square board plus its controls.
  // Allow for controls wrapping on narrower screens. Bound reductions when the
  // keyboard appears or a split view leaves very little usable height.
  // Budget for both phone safe areas. A 44px button still spans at least
  // 24 CSS pixels at this limit; Fit also toggles back to native scale.
  const target = Math.min(Math.max(716, width + 400), 920, Math.floor(height / 0.56));
  if (target <= height) return;
  return { height: target, scale: height / target };
}

export function usePortraitCanvas(enabled: boolean, mounted: boolean, simulated = false) {
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!mounted || !el || typeof ResizeObserver === "undefined") return;
    const phone = window.matchMedia("(max-width: 641px)");
    const reset = () => {
      el.style.removeProperty("--canvas-height");
      el.style.removeProperty("--canvas-scale");
      el.removeAttribute("data-fit");
    };
    const measure = () => {
      const size = (phone.matches || !simulated) && portraitCanvas(el.clientWidth, el.clientHeight);
      el.toggleAttribute("data-can-fit", Boolean(size));
      if (!enabled || !size) return reset();
      el.style.setProperty("--canvas-height", size.height + "px");
      el.style.setProperty("--canvas-scale", String(size.scale));
      el.dataset.fit = "true";
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    phone.addEventListener("change", measure);
    return () => {
      el.removeAttribute("data-can-fit");
      observer.disconnect();
      phone.removeEventListener("change", measure);
      reset();
    };
  }, [enabled, mounted, simulated]);
  return stage;
}
