// @vitest-environment happy-dom
import { act } from "react";
import { renderToString } from "react-dom/server";
import Page from "@/app/page";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HomePage } from "@/components/home/HomePage";
import { apiFetch } from "@/lib/apiUrl";
import { deletionKey } from "@/lib/studioProjectDeletion";

vi.mock("@/components/home/LiveActions", () => ({ LiveActions: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/apiUrl", () => ({ apiFetch: vi.fn() }));

const request = vi.mocked(apiFetch);
const cover = "data:image/jpeg;base64,/9j/2Q==";
const first = { id: "0123456789ab", title: "Build an app", builtAgentName: "Field Log", updatedAt: "2026-12-24T12:00:00Z", status: "built" };
const second = { ...first, id: "abcdefghijkl", builtAgentName: "Reading list", coverUrl: cover, published: true };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(hash = "#projects") {
  history.replaceState(null, "", "/" + hash);
  request.mockResolvedValueOnce(Response.json({ sessions: [first, second] }));
  await act(async () => root.render(<HomePage />));
}
const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
const click = async (selector: string) => act(async () => button(selector).click());
const more = '[aria-label="More options for Field Log"]';
const confirm = ".fh-project-confirm button:last-child";

it("opens projects as editor links and shows only real publication and cover data", async () => {
  await mount();
  expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/session?covers=1"]);
  expect(host.querySelector("main")?.textContent).not.toContain("New project");
  const cards = host.querySelectorAll(".fh-project-grid li");
  expect(cards).toHaveLength(2);
  expect(cards[0].querySelector("a")?.getAttribute("href")).toBe("/studio/app/0123456789ab/editor");
  expect(cards[0].querySelector("time")?.dateTime).toBe(first.updatedAt);
  expect(cards[0].querySelector("img")).toBeNull();
  expect(cards[0].textContent).not.toContain("Published");
  expect(cards[1].textContent).toContain("Published");
  const img = cards[1].querySelector("img")!;
  expect(img.getAttribute("src")).toBe(cover);
  act(() => { img.dispatchEvent(new Event("error")); });
  expect(cards[1].querySelector("img")).toBeNull();
  expect(cards[1].textContent).toContain("Published");
});

it("switches templates and recent projects without losing the full library", async () => {
  history.replaceState(null, "", "/");
  const sessions = Array.from({ length: 26 }, (_, index) => ({
    ...first, id: String(index).padStart(12, "0"), builtAgentName: "Project " + index,
    coverUrl: index === 25 ? cover : "https://example.test/not-a-cover",
  }));
  request.mockResolvedValueOnce(Response.json({ sessions }));
  await act(async () => root.render(<HomePage />));
  expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/session?covers=1"]);
  expect(host.querySelectorAll(".fh-discover .fh-sample")).toHaveLength(3);
  expect(host.querySelector(".fh-browse a")?.getAttribute("href")).toBe("#ideas");
  await click(".fh-views button:last-child");
  expect(host.querySelector(".fh-browse a")?.getAttribute("href")).toBe("#projects");
  expect(host.querySelector(".fh-views [aria-pressed=true]")?.textContent).toBe("My projects");
  expect(Array.from(host.querySelectorAll(".fh-chips button"), button => button.textContent)).toEqual([
    "Event signup", "Pomodoro timer", "Flower shop",
  ]);
  expect(host.querySelectorAll(".fh-project")).toHaveLength(3);
  expect(Array.from(host.querySelectorAll(".fh-rail nav a"), a => a.getAttribute("href"))).toEqual(["/", "/#projects", "/#ideas"]);
  await click(".fh-rail nav a:nth-child(2)");
  expect(host.querySelectorAll(".fh-project")).toHaveLength(26);
  expect(host.querySelectorAll(".fh-project-cover img")).toHaveLength(1);
  expect(host.querySelector(".fh-project:last-child strong")?.textContent).toBe("Project 25");
  expect(host.querySelector(".fh-rail nav")?.textContent).toContain("Explore ideas");
  expect(host.querySelector(".fh-library h1")?.textContent).toBe("My projects");
  expect(request).toHaveBeenCalledTimes(1);
});

it("retries one temporary error, then allows a manual retry", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/");
  request.mockResolvedValueOnce(new Response(null, { status: 503 })).mockRejectedValueOnce(new TypeError());
  await act(async () => root.render(<HomePage />));
  await click(".fh-views button:last-child");
  expect(host.querySelector(".home-error")).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(601); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(host.querySelector(".home-error")?.textContent).toContain("temporarily unavailable");
  request.mockResolvedValueOnce(Response.json({ sessions: [first] }));
  await click(".home-error button");
  expect(host.querySelector(".home-error")).toBeNull();
  expect(host.querySelectorAll(".fh-project")).toHaveLength(1);
});

it("closes the options with Escape and requires explicit confirmation to delete", async () => {
  await mount();
  await click(more);
  act(() => { button(".fh-project-delete").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(button(more).getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button(more));
  await click(more);
  await click(".fh-project-delete");
  const modal = host.querySelector<HTMLDialogElement>(".fh-project-confirm")!;
  expect(modal.open).toBe(true);
  expect(modal.textContent).toContain("Field Log");
  await click(".fh-project-confirm button:first-child");
  expect(modal.open).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  await click(more);
  await click(".fh-project-delete");
  const notify = vi.fn();
  vi.stubGlobal("localStorage", { setItem: notify, removeItem: vi.fn() });
  request.mockResolvedValueOnce(new Response(null, { status: 500 }));
  await click(confirm);
  expect(modal.querySelector('[role="alert"]')).not.toBeNull();
  expect(notify).not.toHaveBeenCalledWith(deletionKey, first.id);
  expect(host.querySelectorAll(".fh-project")).toHaveLength(2);
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  request.mockResolvedValueOnce(Response.json({ sessions: [second] }));
  await click(confirm);
  expect(request).toHaveBeenNthCalledWith(3, "/api/app/0123456789ab", { method: "DELETE" });
  expect(request.mock.calls.at(-1)?.[0]).toBe("/api/session?covers=1");
  expect(notify).toHaveBeenCalledWith(deletionKey, first.id);
  expect(modal.open).toBe(false);
  expect(host.querySelectorAll(".fh-project")).toHaveLength(1);
  expect(host.querySelector(".fh-project strong")?.textContent).toBe("Reading list");
  expect(host.querySelector(".fh-recent")?.textContent).not.toContain("Field Log");
});

it("ignores a late sidebar response after loading the project grid", async () => {
  history.replaceState(null, "", "/#ideas");
  let finish!: (data: Response) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => root.render(<HomePage />));
  request.mockResolvedValueOnce(Response.json({ sessions: [second] }));
  await click(".fh-rail nav a:first-child");
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => { finish(Response.json({ sessions: [first] })); });
  await click(".fh-views button:last-child");
  expect(host.querySelector(".fh-project strong")?.textContent).toBe("Reading list");
  expect(host.querySelector(".fh-project-cover img")).not.toBeNull();
});

it.each([
  ["#projects", "projects", "/api/session?covers=1"],
  ["#ideas", "ideas", "/api/session"],
  ["#other", "home", "/api/session?covers=1"],
])("selects %s before hydration and keeps only the active panel afterwards", async (hash, view, url) => {
  history.replaceState(null, "", "/" + hash);
  act(() => root.unmount());
  host.innerHTML = renderToString(<Page />);
  expect(host.querySelector("script")).toBeNull();
  expect(host.querySelector("[data-home-pending]")).not.toBeNull();
  if (view !== "home") document.documentElement.dataset.homeView = view;
  const panel = host.querySelector(`[data-panel="${view}"]`)!;
  expect(panel.querySelectorAll(".fh-project-placeholder")).toHaveLength(view === "projects" ? 6 : 0);
  if (view === "ideas") expect(panel.querySelector(".fh-gallery")).not.toBeNull();
  const recover = vi.fn();
  request.mockResolvedValueOnce(Response.json({ sessions: [] }));
  await act(async () => {
    root = hydrateRoot(host, <Page />, { onRecoverableError: recover });
  });
  expect(recover).not.toHaveBeenCalled();
  expect(document.documentElement.dataset.homeView).toBeUndefined();
  expect(host.querySelectorAll("main")).toHaveLength(1);
  expect(host.querySelector("main")).toBe(panel);
  expect(host.querySelector('[aria-current="page"]')?.getAttribute("data-nav")).toBe(view);
  expect(request.mock.calls.map(([path]) => path)).toEqual([url]);
  if (view === "home") expect(panel.querySelectorAll(".fh-sample")).toHaveLength(3);
  if (view === "projects") expect(panel.textContent).toContain("No projects yet");
});

it("keeps the active sidebar item and panel aligned after history navigation", async () => {
  await mount();
  for (const view of ["ideas", "home", "projects"]) {
    history.replaceState(null, "", "/#" + view);
    await act(async () => { window.dispatchEvent(new Event("hashchange")); });
    expect(host.querySelector("main")?.dataset.panel).toBe(view);
    expect(host.querySelector('[aria-current="page"]')?.getAttribute("data-nav")).toBe(view);
  }
  expect(request).toHaveBeenCalledTimes(1);
});


it("mounts the page on client navigation without rendering a script", async () => {
  const errors = vi.spyOn(console, "error");
  history.replaceState(null, "", "/#projects");
  request.mockResolvedValueOnce(Response.json({ sessions: [] }));
  await act(async () => root.render(<Page />));
  expect(host.querySelector("script")).toBeNull();
  expect(host.querySelector("main")?.dataset.panel).toBe("projects");
  expect(errors.mock.calls.flat().join(" ")).not.toMatch(/script tag/i);
});

it("bounds a stalled response body and ignores it after retry", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/#projects");
  const late = Promise.withResolvers<{ sessions: typeof first[] }>();
  const response = Response.json({});
  vi.spyOn(response, "json").mockReturnValue(late.promise);
  request.mockResolvedValueOnce(response);
  await act(async () => root.render(<HomePage />));
  await act(async () => { await vi.advanceTimersByTimeAsync(12001); });
  expect(host.querySelector(".home-error")?.textContent).toContain("timed out");
  request.mockResolvedValueOnce(Response.json({ sessions: [second] }));
  await click(".home-error button");
  await act(async () => late.resolve({ sessions: [first] }));
  expect(host.querySelector(".fh-project")?.textContent).toContain("Reading list");
});

it("keeps edit links while suppressing protected project deletion", async () => {
  history.replaceState(null, "", "/#projects");
  request.mockResolvedValueOnce(Response.json({ sessions: [{ ...first, deletionProtected: true }, second] }));
  await act(async () => root.render(<HomePage />));
  expect(host.querySelector(more)).toBeNull();
  expect(host.querySelectorAll(".fh-project-tools")).toHaveLength(1);
  expect(host.querySelectorAll('.oa-project-actions a[href$="/editor"]')).toHaveLength(2);
});
