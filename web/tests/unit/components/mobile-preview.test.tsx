// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { portraitCanvas, prefersFittedPreview, usePortraitCanvas } from "@/components/chat/workspace/mobile-preview";

it.each([
  ["用方向键移动棋盘，自动计分", true],
  ["Build a swipe-controlled puzzle game with a restart button", true],
  ["用手机查看任务清单，支持移动和合并条目", false],
  ["游戏资讯和新闻列表", false],
  ["A form with a score and a submit button", false],
] as const)("selects the initial phone layout for %s", (prompt, expected) => {
  expect(prefersFittedPreview(prompt)).toBe(expected);
});

it.each([[310, 511], [365, 563], [383, 583], [380, 533], [420, 643]])("fits a short %i × %i stage", (w, h) => {
  const {height, scale} = portraitCanvas(w, h)!;
  expect(height).toBeGreaterThanOrEqual(710);
  expect(scale).toBeGreaterThanOrEqual(0.68);
  expect(height * scale).toBeCloseTo(h);
});

it.each([[380, 500], [380, 453], [380, 441], [383, 503], [365, 483]])(
  "keeps the portrait canvas after both safe area insets (%i × %i left)", (w, h) => {
    const canvas = portraitCanvas(w, h)!;
    expect(canvas.height).toBe(w + 400);
    expect(canvas.scale * 44).toBeGreaterThanOrEqual(24);
    expect(canvas.height * canvas.scale).toBeCloseTo(h);
  },
);

it("fits narrow split views while preserving the native desktop breakpoint", () => {
  expect(portraitCanvas(559, 800)?.height).toBe(920);
  expect(portraitCanvas(642, 800)).toBeUndefined();
});

it("leaves hidden, landscape and tall stages at native size", () => {
  for (const [w, h] of [[0, 0], [390, 0], [620, 310], [390, 840], [800, 875]]) {
    expect(portraitCanvas(w, h)).toBeUndefined();
  }
});

it("fits the actual content box, reacts to viewport changes and keeps the frame", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let measure = () => {};
  const disconnect = vi.fn();
  const phone = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal("matchMedia", () => phone);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect = disconnect;
  });
  function Stage({ fit }: { fit: boolean }) {
    return <div ref={usePortraitCanvas(fit, true, true)}><iframe title="Live app" /></div>;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Stage fit />));
    const stage = container.firstElementChild as HTMLElement;
    const frame = stage.firstElementChild;
    let height = 583;
    Object.defineProperties(stage, {clientWidth: {value: 383}, clientHeight: {get: () => height}});
    measure();
    expect(stage.dataset.fit).toBe("true");
    expect(stage.style.getPropertyValue("--canvas-height")).toBe("783px");
    height = 810;
    measure();
    expect(stage.dataset.fit).toBeUndefined();
    height = 583;
    measure();
    expect(stage.dataset.fit).toBe("true");
    phone.matches = false;
    measure();
    expect(stage.dataset.fit).toBeUndefined();
    phone.matches = true;
    measure();
    const initialObserver = measure;
    await act(async () => root.render(<Stage fit={false} />));
    expect(stage.style.getPropertyValue("--canvas-scale")).toBe("");
    expect(stage.firstElementChild).toBe(frame);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(phone.removeEventListener).toHaveBeenCalledWith("change", initialObserver);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
