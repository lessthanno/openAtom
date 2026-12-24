"use client";

import { resolveStudioAppTitle } from "@/lib/studioAppTitle";
import type { MentionHandle } from "@/components/shared/MentionInput";
import { ProjectRail, type Project } from "./ProjectRail";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, Wordmark } from "./home-icons";
import { Inspirations, Composer } from "./home-composer";
import "./home.css";
import "./home-responsive.css";
import "./home-projects.css";

import { apiFetch } from "@/lib/apiUrl";
import { writePendingStudioPrompt } from "@/lib/studioPendingPrompt";
import { createStudioAppSession } from "@/lib/studioSessionCreate";
import { studioEditorPath } from "@/lib/studioUrl";

function relativeTime(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} hr ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric" });
}

export function HomePage() {
  const router = useRouter();
  const inputRef = useRef<MentionHandle>(null);
  const page = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [view, setView] = useState("home");
  const [collapsed, setCollapsed] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const toggleSide = () => (window.matchMedia("(max-width:760px)").matches ? setDrawer((v) => !v) : setCollapsed((v) => !v));
  const navigate = (name: string) => {
    if (location.hash !== "#" + name) location.hash = name;
    setView(name);
    setDrawer(false);
    if (name === "home") setShowProjects(false);
    page.current?.scrollTo({ top: 0 });
  };
  const choose = (text: string) => {
    if (view !== "home") navigate("home");
    setPrompt(text);
    setError(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const list = await apiFetch("/api/session");
      if (!list.ok) throw new Error("The service is temporarily unavailable. Try again later.");
      setProjects(((await list.json()) as { sessions: Project[] }).sessions);
    } catch (cause) {
      setLoadError(cause instanceof Error && !(cause instanceof TypeError) ? cause.message : "Could not connect. Check your network and try again.");
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  useEffect(() => {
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

  async function remove(id: string) {
    setDeletingId(id);
    setError(null);
    try {
      const response = await apiFetch(`/api/app/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error();
      setProjects((current) => current?.filter((project) => project.id !== id) ?? null);
      setConfirmingId(null);
    } catch {
      setLoadError("Could not delete the project. It is still here. Try again.");
    } finally {
      setDeletingId(null);
    }
  }

  const projectList = (
    <div className="home-projects">
      {loadError ? (
        <p className="home-error" role="alert">
          {loadError}{" "}
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        </p>
      ) : projects === null ? (
        <p className="home-muted">Loading…</p>
      ) : projects.length === 0 ? (
        <p className="home-muted">No projects yet. Go back home and describe what you want to build.</p>
      ) : (
        <ul>
          {projects.map((project) => (
            <li key={project.id}>
              <a href={studioEditorPath(project.id)}>
                <strong>{resolveStudioAppTitle({ builtAgentName: project.builtAgentName, sessionTitle: project.title })}</strong>
                <span>
                  {project.status === "built" ? "Built" : "Incomplete"} · {relativeTime(project.updatedAt)}
                </span>
              </a>
              {confirmingId === project.id ? (
                <span className="home-confirm">
                  <button type="button" className="is-danger" disabled={deletingId === project.id} onClick={() => void remove(project.id)}>
                    {deletingId === project.id ? "Deleting…" : "Confirm delete"}
                  </button>
                  <button type="button" disabled={deletingId === project.id} onClick={() => setConfirmingId(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`Delete ${resolveStudioAppTitle({ builtAgentName: project.builtAgentName, sessionTitle: project.title })}`}
                  onClick={() => setConfirmingId(project.id)}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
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
      <div ref={page} className="fh-page">
        <header>
          {toggle}
          <Wordmark />
          <button aria-label="My projects" onClick={() => navigate("projects")}>
            <Icon name="FolderClosed" size={19} />
          </button>
        </header>
        {view === "home" ? (
          <main>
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
            <section className="fh-discover">
              <div className="fh-heading">
                <div className="fh-switch">
                  <button aria-pressed={!showProjects} onClick={() => setShowProjects(false)}>
                    Explore ideas
                  </button>
                  <button aria-pressed={showProjects} onClick={() => setShowProjects(true)}>
                    My projects
                  </button>
                </div>
                <button onClick={() => navigate(showProjects ? "projects" : "ideas")}>
                  View all
                  <Icon name="ArrowRight" size={15} />
                </button>
              </div>
              {showProjects ? projectList : <Inspirations choose={choose} />}
            </section>
          </main>
        ) : (
          <main className="fh-library">
            <div className="fh-heading">
              <h1>{view === "projects" ? "My projects" : "Explore ideas"}</h1>
              <button onClick={() => navigate("home")}>
                <Icon name="Plus" />
                New project
              </button>
            </div>
            {view === "projects" ? projectList : <Inspirations choose={choose} all />}
          </main>
        )}
      </div>
    </div>
  );
}
