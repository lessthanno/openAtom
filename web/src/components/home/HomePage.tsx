"use client";

import { ProjectGrid, ProjectGridSkeleton } from "./ProjectGrid";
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
  const projects = collection?.sessions ?? null;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<string>();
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

  const needsCovers = view === undefined ? undefined : view !== "ideas";
  useEffect(() => {
    if (needsCovers === undefined || (collection && (!needsCovers || collection.covers))) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    async function load(retried = false) {
      setLoadError(null);
      try {
        const list = await apiFetch(needsCovers ? "/api/session?covers=1" : "/api/session", { signal });
        if (signal.aborted) return;
        if (!list.ok && list.status < 500) {
          setLoadError("Could not load projects.");
          return;
        }
        if (!list.ok) throw new Error();
        const { sessions } = (await list.json()) as { sessions: Project[] };
        if (!Array.isArray(sessions)) throw new Error();
        if (!signal.aborted) setCollection({ sessions, covers: needsCovers === true });
      } catch {
        if (signal.aborted) return;
        if (!retried) timer = window.setTimeout(() => void load(true), 600);
        else setLoadError("Projects are temporarily unavailable.");
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [needsCovers, collection, retry]);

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

  const projectList = (compact: boolean) => (
    <div className="home-projects">
      {loadError ? (
        <p className="home-error" role="alert">
          {loadError}{" "}
          <button type="button" onClick={() => setRetry((count) => count + 1)}>
            Retry
          </button>
        </p>
      ) : !collection?.covers || projects === null ? (
        <ProjectGridSkeleton compact={compact} />
      ) : projects.length === 0 ? (
        <p className="home-muted">No projects yet. {compact ? "Describe your idea above to get started." : "Go back home and describe what you want to build."}</p>
      ) : (
        <ProjectGrid
          projects={projects}
          onDeleted={(id) => setCollection((current) => current && { ...current, sessions: current.sessions.filter((project) => project.id !== id) })}
        />
      )}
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
            <section className="fh-discover" aria-label="My projects">
              {projectList(true)}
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
