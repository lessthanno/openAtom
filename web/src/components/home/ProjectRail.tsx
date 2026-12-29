"use client";

import { useRef, type ReactNode } from "react";
import { PRODUCT_NAME } from "@/lib/agentIdentity";
import { resolveStudioAppTitle } from "@/lib/studioAppTitle";
import { Icon, Wordmark } from "./home-icons";
import "./home.css";
import "./home-responsive.css";
import "./home-projects.css";

export interface Project {
  id: string;
  title: string;
  status: "built" | "draft";
  builtAgentName: string | null;
  updatedAt: string;
  coverUrl?: string | null;
  published?: boolean;
  deletionProtected?: boolean;
}

type RailProps = {
  projects: Project[] | null;
  view?: string;
  currentId?: string;
  navigate: (view: string) => void;
  openProject: (id: string) => void;
  toggle: ReactNode;
  toggleSide: () => void;
};

export function ProjectRail({ projects, view, currentId, navigate, openProject, toggle, toggleSide }: RailProps) {
  const help = useRef<HTMLDialogElement>(null);
  const sorted = [...(projects ?? [])].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const recent = sorted.slice(0, 8);
  const current = currentId && sorted.find((project) => project.id === currentId);
  if (current && !recent.includes(current)) recent[7] = current;
  const brand = (
    <button aria-label={`${PRODUCT_NAME} home`} onClick={() => navigate("home")}>
      <Wordmark />
    </button>
  );
  return (
    <>
      <aside className="fh-rail">
        <header>
          {brand}
          {toggle}
          <span>
            <button className="fh-toggle" aria-label="Close sidebar" onClick={toggleSide}>
              <Icon name="X" />
            </button>
          </span>
        </header>
        <nav aria-label="Main navigation">
          {(
            [
              ["home", "House", "Home"],
              ["projects", "FolderClosed", "My projects"],
              ["ideas", "Compass", "Explore ideas"],
            ] as const
          ).map(([id, icon, label]) => (
            <a
              key={id}
              data-nav={id}
              href={id === "home" ? "/" : "/#" + id}
              aria-current={view === id ? "page" : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                navigate(id);
              }}
            >
              <Icon name={icon} />
              {label}
            </a>
          ))}
        </nav>
        {projects && projects.length > 0 && (
          <div className="fh-recent">
            <h2>Recent projects</h2>
            {recent.map((p) => (
              <button
                key={p.id}
                title={resolveStudioAppTitle({ builtAgentName: p.builtAgentName, sessionTitle: p.title })}
                aria-current={p.id === currentId ? "page" : undefined}
                onClick={() => openProject(p.id)}
              >
                <span>{resolveStudioAppTitle({ builtAgentName: p.builtAgentName, sessionTitle: p.title })}</span>
              </button>
            ))}
          </div>
        )}
        <footer>
          <button onClick={() => help.current?.showModal()}>
            <Icon name="CircleHelp" />
            Help
          </button>
        </footer>
      </aside>
      <dialog ref={help} className="fh-dialog" aria-labelledby="help-title">
        <h2 id="help-title">Help</h2>
        <p>
          Describe what you want, then press Enter to create a project. Use Shift + Enter for a new line, or the plus button to import a text file. Inspiration
          cards only fill in a sample you can rewrite.
        </p>
        <p>Type @ to mention a role you want the team to focus on. After you enter the studio, the team will confirm a plan with you.</p>
        <button onClick={() => help.current?.close()}>Got it</button>
      </dialog>
    </>
  );
}
