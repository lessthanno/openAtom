"use client";

import { usePathname, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ProjectRail, type Project } from "@/components/home/ProjectRail";
import { Icon } from "@/components/home/home-icons";
import { studioEditorPath } from "@/lib/studioUrl";
import { useAppResource } from "@/lib/useAppResource";

export function StudioNavigation() {
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const { data } = useAppResource<{ sessions: Project[] }>(open ? "/api/session" : null, open);
  const close = () => dialog.current?.close();
  const go = (href: string) => {
    close();
    if (path !== href) router.push(href);
  };

  return (
    <>
      <button
        type="button"
        className="oa-project-symbol grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg bg-[#eaeae8] text-[#20201f] hover:bg-[#dededb] [&_svg]:size-[15px]"
        aria-label="Open navigation"
        title="Open navigation"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="PanelLeft" />
      </button>
      {open &&
        createPortal(
          <dialog
            ref={(node) => {
              dialog.current = node;
              if (node && !node.open) node.showModal();
            }}
            className="oa-navigation m-0 h-dvh max-h-dvh w-[min(268px,85vw)] max-w-none border-0 bg-[#f7f7f5] p-0 backdrop:bg-[#17171742] [&_.home_.fh-rail]:flex! [&_.home_.fh-rail]:w-full! [&_.fh-recent_button[aria-current]]:bg-[#e9e9e6]! [&_.fh-recent_button[aria-current]]:font-semibold!"
            aria-label="Project navigation"
            onClose={() => setOpen(false)}
            onClick={(event) => {
              if (event.target === dialog.current) close();
            }}
          >
            <div className="home">
              <ProjectRail
                projects={data?.sessions ?? null}
                currentId={data?.sessions.find((p) => studioEditorPath(p.id) === path)?.id}
                navigate={(name) => go(name === "home" ? "/" : "/#" + name)}
                openProject={(id) => go(studioEditorPath(id))}
                toggleSide={close}
                toggle={
                  <button className="fh-toggle" aria-label="Close sidebar" onClick={close}>
                    <Icon name="PanelLeft" />
                  </button>
                }
              />
            </div>
          </dialog>,
          document.body
        )}
    </>
  );
}
