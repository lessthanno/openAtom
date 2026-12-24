"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ProjectRail, type Project } from "@/components/home/ProjectRail";
import { Icon } from "@/components/home/home-icons";
import { studioEditorPath } from "@/lib/studioUrl";
import { useAppResource } from "@/lib/useAppResource";

const narrowScreen = "(width < 1025px)";
function subscribe(update: () => void) {
  const media = window.matchMedia(narrowScreen);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

export function StudioNavigation({ open, currentId, onClose }: { open: boolean; currentId: string; onClose: () => void }) {
  const router = useRouter();
  const compact = useSyncExternalStore(subscribe, () => window.matchMedia(narrowScreen).matches, () => false);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open && !compact) closeButton.current?.focus({ preventScroll: true });
  }, [open, compact]);
  const { data } = useAppResource<{ sessions: Project[] }>(open ? "/api/session" : null, open);
  const close = () => {
    if (dialog.current?.open) dialog.current.close();
    else onClose();
  };
  const go = (href: string) => {
    close();
    if (href !== studioEditorPath(currentId)) router.push(href);
  };
  const rail = (
    <div className="home">
      <ProjectRail
        projects={data?.sessions ?? null}
        currentId={currentId}
        navigate={(name) => go(name === "home" ? "/" : "/#" + name)}
        openProject={(id) => go(studioEditorPath(id))}
        toggleSide={close}
        toggle={
          <button ref={closeButton} className="fh-toggle" aria-label="Close sidebar" onClick={close}>
            <Icon name="PanelLeft" />
          </button>
        }
      />
    </div>
  );

  // The editor, chat and frame stay mounted in the same DOM positions.
  if (!compact) {
    return (
      <div className="oa-navigation oa-navigation-rail" inert={!open} aria-hidden={!open}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !(event.target as HTMLElement).closest("dialog")) close();
        }}
      >
        {rail}
      </div>
    );
  }
  if (!open) return null;
  return createPortal(
    <dialog
      ref={(node) => {
        dialog.current = node;
        if (node && !node.open) node.showModal();
      }}
      className="oa-navigation m-0 h-dvh max-h-dvh w-[min(268px,85vw)] max-w-none border-0 bg-[#f7f7f5] p-0 backdrop:bg-[#17171742]"
      aria-label="Project navigation"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) close();
      }}
    >
      {rail}
    </dialog>,
    document.body
  );
}
