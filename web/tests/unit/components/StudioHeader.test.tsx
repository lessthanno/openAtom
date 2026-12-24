// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { StudioHeader } from "@/components/chat/studio/StudioHeader";

afterEach(() => vi.unstubAllGlobals());

it("expands workspace labels and preview tools without a version or share entry", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const select = vi.fn();
  act(() => root.render(<StudioHeader navigationOpen={false} onOpenNavigation={() => {}} name="Chime Log" onSelect={select} tab="preview" codeReady chatOpen
    toggleChat={() => {}} onBack={() => {}} tools={<button onClick={() => select("refresh")}>Refresh</button>} publish={<button>Publish</button>} />));
  expect(Array.from(container.querySelectorAll("nav > button, nav > details > summary"), node => node.getAttribute("aria-label")))
    .toEqual(["Preview", "Report", "Code"]);
  expect(Array.from(container.querySelectorAll("nav > button")).map(el => el.textContent)).toEqual(["Preview", "Report", "Code"]);
  expect(container.querySelector('[aria-label="Preview tools"]')).toBeNull();
  const refresh = Array.from(container.querySelectorAll("button")).find(el => el.textContent === "Refresh")!;
  refresh.click();
  expect(select).toHaveBeenCalledWith("refresh");
  container.querySelector<HTMLButtonElement>('[aria-label="Code"]')!.click();
  expect(select).toHaveBeenCalledWith("code");
  expect(container.querySelector('[aria-label="Version history"]')).toBeNull();
  expect(container.textContent).toContain("Publish");
  expect(container.textContent).not.toMatch(/versions?|share/i);
  act(() => root.unmount());
});
