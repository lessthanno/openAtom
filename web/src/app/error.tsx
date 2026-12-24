"use client";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="page-message grid min-h-dvh place-content-center justify-items-center gap-3 p-6 text-center">
      <h1 className="m-0 text-2xl font-[650]">Something went wrong</h1>
      <p className="m-0 text-[var(--text-secondary)]">Anything already generated is saved on the server and will not be lost.</p>
      <button type="button" className="mt-2 cursor-pointer rounded-[9px] bg-[var(--text-primary)] px-[18px] py-2.5 text-white" onClick={reset}>
        Reload
      </button>
    </main>
  );
}
