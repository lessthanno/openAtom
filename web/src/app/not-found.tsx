import Link from "next/link";

export default function NotFound() {
  return (
    <main className="page-message grid min-h-dvh place-content-center justify-items-center gap-3 p-6 text-center">
      <h1 className="m-0 text-2xl font-[650]">Page not found</h1>
      <p className="m-0 text-[var(--text-secondary)]">The link may have expired, or the project belongs to a visitor in another browser.</p>
      <Link href="/" className="mt-2 rounded-[9px] bg-[var(--text-primary)] px-[18px] py-2.5 text-white no-underline">
        Back to home
      </Link>
    </main>
  );
}
