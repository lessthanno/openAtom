// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PreviewPane, PreviewTools } from "@/components/chat/workspace/preview-pane";
import type { StudioController } from "@/components/chat/workspace/use-studio-controller";

it("reuses the same button and iframe when switching device width", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  const root = createRoot(element);
  const setPreviewVersion = vi.fn();
  const checkPreviewRuntime = vi.fn();
  function App() {
    const [previewDevice, setPreviewDevice] = useState("desktop");
    const [sourceOnlyPreview, setSourceOnlyPreview] = useState(true);
    const studio = {
      sourceOnlyPreview, setSourceOnlyPreview,
      previewDevice, setPreviewDevice, setPreviewVersion, checkPreviewRuntime,
      activeTab: "preview", previewVersion: 1, previewFiles: [], previewView: "ready",
      hasPreviewUrl: true, iframeUrl: "about:blank", previewIframeRef: useRef(null),
      previewReadyRef: { current: false }, finishPreviewRefresh: vi.fn(), clearPreviewRevealTimer: vi.fn(),
    } as unknown as StudioController;
    return <><PreviewTools studio={studio} /><PreviewPane studio={studio} /></>;
  }
  try {
    act(() => root.render(<App />));
    const button = element.querySelector<HTMLButtonElement>('button[aria-label="Switch to mobile preview"]')!;
    const frame = element.querySelector("iframe")!;
    expect(frame).toBeTruthy();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain("previous preview");
    act(() => element.querySelector<HTMLButtonElement>('[aria-label="Dismiss preview notice"]')!.click());
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(element.querySelector("iframe")).toBe(frame);
    for (const device of ["mobile", "desktop"]) {
      expect(element.querySelectorAll('button[aria-label^="Switch to "]')).toHaveLength(1);
      expect(button.title).toBe("Switch to " + device + " preview");
      expect(button.getAttribute("aria-label")).toBe(button.title);
      expect(button.querySelector("rect")?.getAttribute("width")).toBe(device === "mobile" ? "10" : "18");
      act(() => button.click());
      expect(element.querySelector(".x-studio-preview-stage")?.getAttribute("data-device")).toBe(device);
      expect(element.querySelector("iframe")).toBe(frame);
      expect(element.querySelector('button[aria-label^="Switch to "]')).toBe(button);
    }
    expect(setPreviewVersion).not.toHaveBeenCalled();
    expect(checkPreviewRuntime).not.toHaveBeenCalled();
    expect(element.querySelector('[aria-label="Refresh preview"]')).toBeTruthy();
    expect(element.querySelector('[aria-label="Open preview in a new tab"]')).toBeTruthy();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
