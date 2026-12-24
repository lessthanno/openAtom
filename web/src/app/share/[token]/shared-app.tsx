"use client";

import { useCallback, useEffect, useState } from "react";
import { Wordmark } from "@/components/home/home-icons";
import { AgentPortrait } from "@/components/shared/AgentPortrait";
import { apiFetch } from "@/lib/apiUrl";
import styles from "./share.module.css";

type Snapshot = { title: string; label: string; summary?: string };
type RequestKind = "info" | "preview";
class Unavailable extends Error {}

async function request(token: string, kind: RequestKind, signal: AbortSignal) {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Unavailable();
  const path = "/api/share/" + encodeURIComponent(token) + (kind === "info" ? "" : "/preview");
  const response = await apiFetch(path, {
    method: kind === "info" ? "GET" : "POST",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(kind === "info" ? 20000 : 120000)]),
  });
  if ([403, 404, 410].includes(response.status)) throw new Unavailable();
  if (!response.ok) throw new Error();
  const body: unknown = await response.json();
  const data = body && typeof body === "object" && "data" in body ? body.data : body;
  if (!data || typeof data !== "object") throw new Error();
  return data as Record<string, unknown>;
}

function snapshot({ title, label, summary }: Record<string, unknown>): Snapshot {
  if (typeof title !== "string" || !title.trim() || typeof label !== "string" || !label.trim()) throw new Error();
  const description = typeof summary === "string" ? summary.trim() : "";
  return { title: title.trim(), label: label.trim(), summary: description === title.trim() ? undefined : description };
}

function previewSource({ previewUrl }: Record<string, unknown>) {
  if (typeof previewUrl !== "string") throw new Error();
  const url = new URL(previewUrl);
  const local = ["localhost", "[::1]"].includes(url.hostname) || /^127(\.\d{1,3}){3}$/.test(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error();
  // Interactive apps need an origin for modules and storage. Never grant those
  // sandbox privileges to a document on the workspace's own origin.
  if (url.username || url.password || url.origin === window.location.origin) throw new Error();
  return url.href;
}

function Status({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <div className={styles.status} role="status">
      <AgentPortrait agentKey="impl" size={58} />
      <p>{text}</p>
      {retry && (
        <button className="btn-secondary" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

function Preview({ token, summary, onExpired }: { token: string; summary?: string; onExpired: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request(token, "preview", signal)
      .then(previewSource)
      .then((url) => {
        if (!signal.aborted) setSource(url);
      })
      .catch((error) => {
        if (signal.aborted) return;
        if (error instanceof Unavailable) onExpired();
        else setFailed(true);
      });
    return () => controller.abort();
  }, [token, attempt, onExpired]);

  function retry() {
    setSource("");
    setFailed(false);
    setAttempt((n) => n + 1);
  }
  return (
    <>
      <section className={styles.stage} aria-label="Preview">
        {failed ? (
          <Status text="The preview couldn't open." retry={retry} />
        ) : !source ? (
          <Status text="Starting the interactive preview…" />
        ) : (
          <iframe
            src={source}
            title="Shared app preview"
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-forms allow-same-origin"
            onError={() => setFailed(true)}
          />
        )}
      </section>
      <footer className={styles.footer}>
        {summary && <p className={styles.summary}>{summary}</p>}
        {source && !failed && (
          <button className={styles.reload} type="button" onClick={retry} title="Reload preview" aria-label="Reload preview">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6" />
            </svg>
          </button>
        )}
      </footer>
    </>
  );
}

export function SharedApp({ token }: { token: string }) {
  const [info, setInfo] = useState<Snapshot>();
  const [state, setState] = useState<"loading" | "ready" | "failed" | "expired">("loading");

  useEffect(() => {
    if (state !== "loading") return;
    const controller = new AbortController();
    const { signal } = controller;
    request(token, "info", signal)
      .then(snapshot)
      .then((data) => {
        if (signal.aborted) return;
        setInfo(data);
        setState("ready");
      })
      .catch((error) => {
        if (!signal.aborted) setState(error instanceof Unavailable ? "expired" : "failed");
      });
    return () => controller.abort();
  }, [token, state]);

  const onExpired = useCallback(() => setState("expired"), []);
  const visible = state === "ready" && info;
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <a href="/" referrerPolicy="no-referrer">
          <Wordmark />
        </a>
        {visible && (
          <div className={styles.identity}>
            <h1 title={info.title}>{info.title}</h1>
            <span className={styles.version}>{info.label}</span>
            <span>Read-only</span>
          </div>
        )}
      </header>
      {visible ? (
        <Preview token={token} summary={info.summary} onExpired={onExpired} />
      ) : (
        <section className={styles.stage} aria-label="Preview">
          {state === "loading" && <Status text="Opening shared app…" />}
          {state === "failed" && <Status text="We couldn't load this app." retry={() => setState("loading")} />}
          {state === "expired" && <Status text="This link is unavailable. Ask the owner for a new link." />}
        </section>
      )}
    </main>
  );
}
