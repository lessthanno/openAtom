import { withBasePath } from "@/lib/apiUrl";

/* ─── Sub-components ─── */

interface StudioSessionLoadErrorPageProps {
  status: number;
  kind: "missing" | "error";
  onRetry: () => void;
  onBack: () => void;
}

export function StudioSessionLoadErrorPage({ status, kind, onRetry, onBack }: StudioSessionLoadErrorPageProps) {
  const missing = kind === "missing";
  return (
    <main
      role="alert"
      aria-live="assertive"
      style={{
        flex: 1,
        minHeight: 0,
        display: "grid",
        placeItems: "center",
        padding: 32,
        background: "var(--bg-surface)",
      }}
    >
      <section
        style={{
          width: "min(560px, 100%)",
          padding: "40px 36px",
          border: "1px solid var(--border-subtle)",
          borderRadius: 20,
          background: "var(--bg-primary)",
          boxShadow: "0 18px 48px rgba(28,25,23,0.08)",
        }}
      >
        <span style={{ color: "var(--text-tertiary)", fontSize: 13, fontWeight: 700, letterSpacing: "0.08em" }}>HTTP {status}</span>
        <h1 style={{ margin: "12px 0 10px", color: "var(--text-primary)", fontSize: 30, lineHeight: 1.15 }}>
          {missing ? "Project not found" : "Studio could not open"}
        </h1>
        <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: 16, lineHeight: 1.65 }}>
          {missing
            ? "This project does not exist or is not available to this visitor."
            : `The service returned ${status}. The project is unchanged. Try again.`}
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 28 }}>
          {!missing && (
            <button type="button" className="btn btn-primary" onClick={onRetry}>
              Retry
            </button>
          )}
          {missing ? (
            <a className="btn btn-secondary" href={withBasePath("/")}>
              Back to home
            </a>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              Back to home
            </button>
          )}
        </div>
      </section>
    </main>
  );
}
