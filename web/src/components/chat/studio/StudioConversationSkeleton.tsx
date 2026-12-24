"use client";

/**
 * Mirrors the real Studio transcript while the persisted conversation is
 * being resolved. This stays separate from build/SSE progress so sandbox
 * recovery never covers messages that have already loaded.
 */
export function StudioConversationSkeleton({ visible }: { visible: boolean }) {
  return (
    <div
      className={`studio-conversation-skeleton pointer-events-none absolute inset-x-5 top-4 z-[1] grid gap-10 transition-[opacity,visibility] duration-[160ms] ${visible ? "is-visible visible opacity-100" : "invisible opacity-0"}`}
      {...(visible
        ? {
            role: "status",
            "aria-live": "polite" as const,
            "aria-label": "Loading conversation",
          }
        : { "aria-hidden": true })}
    >
      <div className="studio-conversation-skeleton-user flex items-start justify-end gap-3 pl-12" aria-hidden="true">
        <div className="studio-conversation-skeleton-bubble grid w-[min(260px,100%)] gap-2.5 rounded-[22px] bg-[var(--bg-muted)] px-5 py-[18px]">
          <span className="studio-conversation-skeleton-line block h-[11px] rounded-full" />
          <span className="studio-conversation-skeleton-line is-medium block h-[11px] w-[78%] rounded-full" />
          <span className="studio-conversation-skeleton-line is-short block h-[11px] w-[48%] rounded-full" />
        </div>
      </div>

      <div className="studio-conversation-skeleton-assistant flex items-start gap-3 pr-8" aria-hidden="true">
        <div className="studio-conversation-skeleton-copy grid min-w-0 flex-1 gap-2.5 pt-[3px]">
          <span className="studio-conversation-skeleton-label mb-1 block h-[13px] w-[84px] rounded-full" />
          <span className="studio-conversation-skeleton-line block h-[11px] rounded-full" />
          <span className="studio-conversation-skeleton-line is-medium block h-[11px] w-[78%] rounded-full" />
          <span className="studio-conversation-skeleton-line is-short block h-[11px] w-[48%] rounded-full" />
        </div>
      </div>
    </div>
  );
}
