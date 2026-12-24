"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { StudioNavigation } from "./StudioNavigation";
import { PRODUCT_NAME } from "@/lib/agentIdentity";
import type { StudioEditorTab } from "@/lib/studioUrl";

const icons = {
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2",
  collapse: "m11 5-7 7 7 7m9-14-7 7 7 7",
  expand: "m4 5 7 7-7 7m9-14 7 7-7 7",
  preview: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  report:
    "M3 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0M13 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0M17 2l1.7 3.3L22 7l-3.3 1.7L17 12l-1.7-3.3L12 7l3.3-1.7Z",
  code: "m7 6-6 6 6 6M17 6l6 6-6 6M14 3l-4 18",
  versions: "M3 7V5a2 2 0 0 1 2-2h5l2 3h6a2 2 0 0 1 2 2v1M2 9h20l-2 10a2 2 0 0 1-2 1H6a2 2 0 0 1-2-1Z",
  more: "M4 12h.1m7.9 0h.1m7.9 0h.1",
  down: "m6 9 6 6 6-6",
  plus: "M5 12h14M12 5v14",
  latest: "M12 3v17m-7-7 7 7 7-7",
  forward: "M6 18 18 6M6 6h12v12",
};

export function StudioIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3.5 : 1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

export function StudioPopover({ label, trigger, children }: { label: string; trigger: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const hide = (event: Event) => {
      const el = ref.current;
      if (el?.open && (event.target === window || !el.contains(event.target as Node))) el.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      const el = ref.current;
      if (event.key !== "Escape" || !el?.open) return;
      el.open = false;
      el.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", hide);
    document.addEventListener("focusin", hide);
    document.addEventListener("keydown", escape);
    window.addEventListener("blur", hide);
    return () => {
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("focusin", hide);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("blur", hide);
    };
  }, []);
  return (
    <details ref={ref} className="oa-pop relative">
      <summary className="flex min-w-0 list-none items-center gap-2 rounded-lg px-1 py-1 hover:bg-[#eaeae8] [&::-webkit-details-marker]:hidden" aria-label={label} title={label}>
        {trigger}
      </summary>
      <div
        className="oa-panel absolute top-[calc(100%+8px)] z-[12] min-w-[162px] rounded-[13px] border border-[#e7e7e4] bg-white p-[5px] shadow-[0_8px_28px_#0001,0_2px_6px_#0001] [&_a]:flex [&_a]:w-full [&_a]:items-center [&_a]:gap-[9px] [&_a]:rounded-lg [&_a]:px-3 [&_a]:py-[9px] [&_a]:text-left [&_a]:text-[13px] [&_a]:font-medium [&_a]:text-[#383836] [&_a]:no-underline [&_a:hover]:bg-[#f4f4f2] [&_button]:flex [&_button]:w-full [&_button]:items-center [&_button]:gap-[9px] [&_button]:rounded-lg [&_button]:px-3 [&_button]:py-[9px] [&_button]:text-left [&_button]:text-[13px] [&_button]:font-medium [&_button]:text-[#383836] [&_button:hover]:bg-[#f4f4f2]"
        onClick={(e) => {
          if ((e.target as Element).closest("button,a") && ref.current) ref.current.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}

type HeaderProps = {
  name: string;
  tab: StudioEditorTab;
  onSelect: (next: StudioEditorTab) => void;
  codeReady: boolean;
  chatOpen: boolean;
  toggleChat: () => void;
  onBack: () => void;
  tools: ReactNode;
  publish: ReactNode;
};

export function StudioHeader({ name, tab, onSelect, codeReady, chatOpen, toggleChat, onBack, tools, publish }: HeaderProps) {
  const toggleLabel = chatOpen ? "Collapse conversation" : "Show conversation";
  return (
    <header
      className="oa-header relative z-20 flex h-[46px] min-w-0 shrink-0 items-center pr-3 text-sm max-[640px]:pr-[9px] [&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-[#616ac6] [&_a:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-[#616ac6] [&_button:focus-visible]:outline-offset-2 [&_summary:focus-visible]:outline-2 [&_summary:focus-visible]:outline-[#616ac6] [&_summary:focus-visible]:outline-offset-2"
      data-split={chatOpen && tab === "preview"}
    >
      <div
        className={`oa-project flex shrink-0 items-center gap-1.5 py-0 pr-[15px] pl-2 max-[1024px]:min-[641px]:gap-0.5 max-[1024px]:min-[641px]:pr-1.5 max-[640px]:min-w-0 max-[640px]:flex-1 max-[640px]:px-[5px] ${chatOpen && tab === "preview" ? "w-[var(--oa-side)] max-[640px]:w-auto" : "w-[min(29vw,310px)] max-[640px]:w-auto"}`}
      >
        <StudioNavigation />
        <div className="mr-auto min-w-0 [&_summary>svg]:shrink-0">
          <StudioPopover
            label={name + " · Project menu"}
            trigger={
              <>
                <strong className="truncate font-semibold tracking-[-0.02em]">{name}</strong>
                <StudioIcon name="down" />
              </>
            }
          >
            <button onClick={onBack}>Back</button>
            <a href="/#projects">My projects</a>
            <a href="/">New project</a>
          </StudioPopover>
        </div>
        <button
          className="inline-flex size-[30px] shrink-0 items-center justify-center rounded-lg text-[#525250] hover:bg-[#eaeae8]"
          aria-label="Version history"
          title="Version history"
          onClick={() => onSelect("versions")}
        >
          <StudioIcon name="history" />
        </button>
        {tab === "preview" && (
          <button
            className="oa-fold inline-flex size-[30px] shrink-0 items-center justify-center rounded-lg text-[#525250] hover:bg-[#eaeae8] max-[640px]:hidden"
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={toggleChat}
          >
            <StudioIcon name={chatOpen ? "collapse" : "expand"} />
          </button>
        )}
      </div>
      <nav aria-label={PRODUCT_NAME + " workspace"} className="oa-switch flex items-center gap-px rounded-[11px] bg-[#efefed] p-0.5 leading-none max-[640px]:mr-[5px] [&_.oa-panel]:right-0 [&_.oa-panel]:min-w-0">
        {(["preview", "report", "code", "versions"] as const).map((id) => {
          const label = id[0].toUpperCase() + id.slice(1);
          return (
            <button
              key={id}
              type="button"
              className={`inline-flex h-[27px] min-w-[34px] items-center justify-center gap-[5px] rounded-lg px-2 text-[#80807e] hover:bg-[#eaeae8] disabled:cursor-default disabled:opacity-45 max-[640px]:hidden ${tab === id ? "bg-white font-[550] text-[#20201f] shadow-[0_1px_4px_#0001,0_0_0_1px_#00000008]" : ""}`}
              aria-label={label}
              title={label}
              disabled={id === "code" && !codeReady}
              aria-pressed={tab === id}
              onClick={() => onSelect(id)}
            >
              <StudioIcon name={id} />
              {tab === id && <span className="max-[1024px]:hidden">{label}</span>}
            </button>
          );
        })}
        {tab === "preview" && (
          <StudioPopover label="Preview tools" trigger={<StudioIcon name="more" />}>
            {tools}
          </StudioPopover>
        )}
      </nav>
      <div className="oa-publish ml-auto shrink-0">{publish}</div>
    </header>
  );
}
