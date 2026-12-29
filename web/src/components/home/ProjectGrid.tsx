"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/apiUrl";
import { resolveStudioAppTitle } from "@/lib/studioAppTitle";
import { announceProjectDeletion } from "@/lib/studioProjectDeletion";
import { studioEditorPath } from "@/lib/studioUrl";
import { LiveActions } from "./LiveActions";
import { Icon } from "./home-icons";
import type { Project } from "./ProjectRail";

function projectTitle(project: Project) {
  return resolveStudioAppTitle({ builtAgentName: project.builtAgentName, sessionTitle: project.title });
}

function ProjectCover({ project }: { project: Project }) {
  const [failed, setFailed] = useState<string>();
  const src = project.coverUrl;
  return (
    <span className="fh-project-cover">
      {src && src !== failed && /^data:image\/(?:jpeg|png|webp);base64,/i.test(src) ? (
        <img src={src} loading="lazy" alt="" onError={() => setFailed(src)} />
      ) : (
        <Icon name="FolderClosed" size={34} />
      )}
      {project.published === true && (
        <span className="fh-published">
          <Icon name="Globe" size={13} />
          Published
        </span>
      )}
    </span>
  );
}

export function ProjectGrid({ projects, onDeleted, loadingSlots }: { loadingSlots: number; projects: Project[]; onDeleted: (id: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [target, setTarget] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  async function remove() {
    if (!target || deleting || !projects.some((p) => p.id === target.id && !p.deletionProtected)) return;
    setDeleting(true);
    setFailed(false);
    try {
      const response = await apiFetch(`/api/app/${encodeURIComponent(target.id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error();
      announceProjectDeletion(target.id);
      dialog.current?.close();
      onDeleted(target.id);
    } catch {
      setFailed(true);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <ul className="fh-project-grid" aria-busy={loadingSlots > 0}>
        {projects.map((project) => {
          const title = projectTitle(project);
          const expanded = open === project.id;
          return (
            <li key={project.id} className="fh-project">
              <a href={studioEditorPath(project.id)} title={title}>
                <ProjectCover project={project} />
                <span className="fh-project-caption">
                  <strong>{title}</strong>
                  <time dateTime={project.updatedAt}>{new Date(project.updatedAt).toLocaleDateString("en-US")}</time>
                </span>
              </a>
              <div className="oa-project-actions">
                <a href={studioEditorPath(project.id)}>Edit</a>
                {project.published && <LiveActions id={project.id} />}
              </div>
              {!project.deletionProtected && (
                <div
                  className="fh-project-tools"
                  ref={expanded ? menu : undefined}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setOpen(null);
                      event.currentTarget.querySelector("button")?.focus();
                    }
                  }}
                >
                  <button type="button" aria-label={`More options for ${title}`} aria-expanded={expanded} onClick={() => setOpen(expanded ? null : project.id)}>
                    <Icon name="More" size={20} />
                  </button>
                  {expanded && (
                    <button
                      className="fh-project-delete"
                      type="button"
                      onClick={() => {
                        menu.current?.querySelector("button")?.focus();
                        setOpen(null);
                        setTarget(project);
                        setFailed(false);
                        dialog.current?.showModal();
                      }}
                    >
                      <Icon name="Trash" size={15} />
                      Delete
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {Array.from({ length: Math.max(0, loadingSlots - projects.length) }, (_, i) => (
          <li key={`pending-${i}`} aria-hidden="true" className="fh-project-placeholder">
            <span className="fh-project-cover" />
            <span className="fh-project-caption" />
          </li>
        ))}
      </ul>
      <dialog
        ref={dialog}
        className="fh-dialog fh-project-confirm"
        aria-labelledby="delete-project-title"
        aria-describedby="delete-project-detail"
        onCancel={(event) => { if (deleting) event.preventDefault(); }}
      >
        <h2 id="delete-project-title">Delete project?</h2>
        <p id="delete-project-detail">This will permanently delete <strong>{target && projectTitle(target)}</strong>. {target?.published && "The published app will also go offline. "}This action cannot be undone.</p>
        {failed && <p role="alert">Could not delete the project. Please try again.</p>}
        <div>
          <button type="button" disabled={deleting} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="button" disabled={deleting} onClick={() => void remove()}>{deleting ? "Deleting…" : "Confirm delete"}</button>
        </div>
      </dialog>
    </>
  );
}
