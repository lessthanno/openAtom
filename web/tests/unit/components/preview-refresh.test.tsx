// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { StudioHeader } from "@/components/chat/studio/StudioHeader";
import { PreviewTools } from "@/components/chat/workspace/preview-pane";
import type { StudioController } from "@/components/chat/workspace/use-studio-controller";

it.each([320, 400, 740, 741, 1068])("refreshes the current preview from the toolbar at %ipx", (width) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 740px)" && width <= 740,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  const select = vi.fn();
  const refresh = vi.fn();
  const version = vi.fn();
  const timer = { current: 0 };
  const frame = {
    get location() {
      throw new DOMException("Cross-origin preview", "SecurityError");
    },
  };
  const studio = {
    previewIframeRef: { current: { contentWindow: frame } },
    iframeUrlRef: { current: "https://preview.example/" },
    runtimeSidRef: { current: "s_1234567890abcdef" },
    previewRefreshTimerRef: timer,
    clearPreviewRefreshTimer: vi.fn(),
    setPreviewRefreshing: vi.fn(),
    setPreviewVersion: version,
    checkPreviewRuntime: refresh,
    previewDevice: "desktop",
  } as unknown as StudioController;
  try {
    act(() => root.render(
      <StudioHeader navigationOpen={false} onOpenNavigation={vi.fn()} name="Tasks" tab="preview" onSelect={select}
        codeReady chatOpen={false} toggleChat={vi.fn()} onBack={vi.fn()} publish={null} tools={<PreviewTools studio={studio} />} />
    ));
    const trigger = container.querySelector<HTMLElement>('summary[aria-label="Preview tools"]');
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh preview"]')!;
    const menu = button.closest("details");
    if (width <= 740) {
      expect(menu?.open).toBe(false);
      act(() => trigger!.click());
      expect(menu?.open).toBe(true);
    } else {
      expect(trigger).toBeNull();
      expect(menu).toBeNull();
    }
    expect(refresh).not.toHaveBeenCalled();
    act(() => button.click());
    expect(menu?.open).not.toBe(true);
    expect(version).toHaveBeenCalledTimes(1);
    expect(version.mock.calls[0][0](2)).toBe(3);
    expect(refresh).toHaveBeenCalledExactlyOnceWith("manual");
    expect(select).not.toHaveBeenCalled();
  } finally {
    window.clearTimeout(timer.current);
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
