"use client";

import { ProjectGrid } from "./ProjectGrid";
import type { MentionHandle } from "@/components/shared/MentionInput";
import { ProjectRail, type Project } from "./ProjectRail";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, Wordmark } from "./home-icons";
import { Inspirations, Composer } from "./home-composer";
import "./home.css";
import "./home-responsive.css";
import "./home-projects.css";

import { apiFetch } from "@/lib/apiUrl";
import { writePendingStudioPrompt } from "@/lib/studioPendingPrompt";
import { createStudioAppSession } from "@/lib/studioSessionCreate";
import { studioEditorPath } from "@/lib/studioUrl";

export function HomePage() {
  const router = useRouter();
  const inputRef = useRef<MentionHandle>(null);
  const page = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collection, setCollection] = useState<{ sessions: Project[]; covers: boolean } | null>(null);
  const projects = collection?.sessions ?? [];
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<string>();
  const [showProjects, setShowProjects] = useState(false);
  const [onlyLive, setOnlyLive] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const toggleSide = () => (window.matchMedia("(max-width:760px)").matches ? setDrawer((v) => !v) : setCollapsed((v) => !v));
  const navigate = (name: string) => {
    if (location.hash !== "#" + name) location.hash = name;
    setView(name);
    setDrawer(false);
    page.current?.scrollTo({ top: 0 });
  };
  const choose = (text: string) => {
    if (view !== "home") navigate("home");
    setPrompt(text);
    setError(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const needsCovers = view === undefined ? undefined : view !== "ideas" || collection?.covers === true;
  useEffect(() => {
    if (needsCovers === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    const deadline = window.setTimeout(() => {
      controller.abort();
      window.clearTimeout(timer);
      setLoadError("Loading projects timed out.");
    }, 12_000);
    async function load(retried = false) {
      setLoadError(null);
      try {
        const list = await apiFetch(needsCovers ? "/api/session?covers=1" : "/api/session", { signal });
        if (signal.aborted) return;
        if (!list.ok && list.status < 500) {
          window.clearTimeout(deadline);
          setLoadError("Could not load projects.");
          return;
        }
        if (!list.ok) throw new Error();
        const { sessions } = (await list.json()) as { sessions: Project[] };
        if (!Array.isArray(sessions)) throw new Error();
        window.clearTimeout(deadline);
        if (!signal.aborted) setCollection(current => needsCovers || !current?.covers ? { sessions, covers: needsCovers === true } : current);
      } catch {
        if (signal.aborted) return;
        if (!retried) timer = window.setTimeout(() => void load(true), 600);
        else {
          window.clearTimeout(deadline);
          setLoadError("Projects are temporarily unavailable.");
        }
      }
    }
    void load();
    return () => {
      window.clearTimeout(deadline);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [needsCovers, retry]);

  useLayoutEffect(() => {
    const syncHash = () => {
      const name = window.location.hash.slice(1);
      setView(name === "projects" || name === "ideas" ? name : "home");
      setDrawer(false);
      page.current?.scrollTo({ top: 0 });
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  useLayoutEffect(() => {
    if (view) delete document.documentElement.dataset.homeView;
  }, [view]);

  async function start(text: string) {
    if (!text || creating) return;
    setCreating(true);
    setError(null);
    try {
      const { sid } = await createStudioAppSession({ message: text });
      if (!writePendingStudioPrompt(sid, text)) throw new Error("This browser blocked local storage, so generation cannot start. Allow storage and try again.");
      router.push(studioEditorPath(sid));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the project. Try again.");
      setCreating(false);
    }
  }

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible" && location.hash !== "#ideas") setRetry(n => n + 1);
    };
    document.addEventListener("visibilitychange", refresh);
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    window.addEventListener("pageshow", restore);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  const published = projects.filter(project => project.published);
  const projectList = (compact: boolean) => (
    <div className="home-projects">
      {loadError && (
        <p className="home-error" role="alert">
          {loadError}{" "}
          <button type="button" onClick={() => setRetry((count) => count + 1)}>Retry</button>
        </p>
      )}
      {!compact && <div className="oa-project-filters" role="group" aria-label="Filter projects">
        <button type="button" aria-pressed={!onlyLive} onClick={() => setOnlyLive(false)}>All</button>
        <button type="button" aria-pressed={onlyLive} onClick={() => setOnlyLive(true)}>Published</button>
      </div>}
      {!loadError && collection?.covers && !(onlyLive && !compact ? published : projects).length && (
        <p className="home-muted">{onlyLive && !compact ? "No published apps yet." : "No projects yet. Describe your idea on the home page to get started."}</p>
      )}
      <ProjectGrid
        projects={compact ? projects.slice(0, 3) : onlyLive ? published : projects}
        loadingSlots={!loadError && !collection?.covers ? (compact ? 3 : 6) : 0}
        onDeleted={(id) => {
          setCollection(current => current && { ...current, sessions: current.sessions.filter(project => project.id !== id) });
          setRetry(n => n + 1);
        }}
      />
    </div>
  );

  const toggle = (
    <button className="fh-toggle" aria-label={collapsed ? "Expand sidebar" : "Toggle sidebar"} onClick={toggleSide}>
      <Icon name="PanelLeft" />
    </button>
  );
  return (
    <div
      data-home-pending={!view || undefined}
      className={`home${collapsed ? " collapsed" : ""}${drawer ? " drawer" : ""}`}
      onKeyDown={(e) => {
        if (e.key === "Escape") setDrawer(false);
      }}
    >
      <button className="fh-overlay" onClick={() => setDrawer(false)} tabIndex={-1} aria-label="Close navigation" />
      <ProjectRail
        projects={projects}
        view={view}
        navigate={navigate}
        toggle={toggle}
        toggleSide={toggleSide}
        openProject={(id) => router.push(studioEditorPath(id))}
      />
      <div ref={page} className={view === "projects" ? "fh-page fh-project-page" : "fh-page"}>
        <header>
          {toggle}
          <Wordmark />
          <button aria-label="My projects" onClick={() => navigate("projects")}>
            <Icon name="FolderClosed" size={19} />
          </button>
        </header>
        {(!view || view === "home") && (
          <main data-panel="home">
            <Composer
              prompt={prompt}
              inputRef={inputRef}
              change={setPrompt}
              start={start}
              creating={creating}
              error={error}
              setError={setError}
              choose={choose}
            />
            <section className="fh-discover" aria-label="Workspace">
              <div className="fh-browse">
                <div className="fh-views" role="group" aria-label="Browse">
                  <button type="button" aria-pressed={!showProjects} onClick={() => setShowProjects(false)}>Templates</button>
                  <button type="button" aria-pressed={showProjects} onClick={() => setShowProjects(true)}>My projects</button>
                </div>
                <a href={showProjects ? "#projects" : "#ideas"}>
                  View all <Icon name="ArrowRight" size={15} />
                </a>
              </div>
              {showProjects ? projectList(true) : <Inspirations choose={choose} />}
            </section>
          </main>
        )}
        {(!view || view === "projects") && (
          <main className="fh-library" data-panel="projects">
            <div className="fh-heading"><h1>My projects</h1></div>
            {projectList(false)}
          </main>
        )}
        {(!view || view === "ideas") && (
          <main className="fh-library" data-panel="ideas">
            <div className="fh-heading"><h1>Explore ideas</h1></div>
            <Inspirations choose={choose} all />
          </main>
        )}
      </div>
    </div>
  );
}
