import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/apiUrl";
import type { CodeTarget } from "../code-target";
import type { StudioController } from "../use-studio-controller";

export type Source = { text: string; before?: string; copied: string; note?: string; whole?: "added" | "deleted" };
type Snapshot = { before: string | null; after: string | null };

export function sourceLineCount(text: string) {
  return text ? text.replace(/(?:\r\n|[\r\n])$/, "").split(/\r\n|[\r\n]/).length : 0;
}

export function fromSnapshot(mode: CodeTarget["mode"], pair: Snapshot): Source {
  if (
    !pair ||
    (typeof pair.before !== "string" && pair.before !== null) ||
    (typeof pair.after !== "string" && pair.after !== null) ||
    (pair.before === null && pair.after === null)
  )
    throw Error("Missing file");
  const text = pair.after ?? pair.before ?? "";
  if (mode !== "diff") return { text, copied: text };
  return {
    whole: pair.before === null ? "added" : pair.after === null ? "deleted" : undefined,
    before: pair.before ?? "",
    text: pair.after ?? "",
    copied: text,
    note: pair.after === null ? "Deleted file · Copy and download use the previous source" : undefined,
  };
}

export function useSource(studio: StudioController, target?: CodeTarget) {
  const { sid, loading, activeTurnIdRef } = studio;
  const [snapshot, set] = useState<{ target: CodeTarget; value?: Source; error?: string }>();
  const [revision, reload] = useState(0);
  const inspect = target?.mode === "read" || target?.mode === "diff";
  const working = inspect && target?.live && !target.turnId;
  const ongoing = target?.live && loading && activeTurnIdRef.current === target.turnId;
  useEffect(() => {
    if (!target || !inspect || working) return;
    if (!sid || !target.turnId) {
      set({ target, error: "No original source was recorded for this step." });
      return;
    }
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: "no-store" as const };
    set(undefined);
    const load = async () => {
      const query = new URLSearchParams({ turnId: target.turnId!, path: target.path });
      const r = await apiFetch("/api/app/" + encodeURIComponent(sid) + "/turn-file?" + query, options);
      if (r.ok) return fromSnapshot(target.mode, await r.json());
      if (r.status === 404 && ongoing) {
        const live = await apiFetch(
          "/api/app/session/" + encodeURIComponent(sid) + "/files?path=" + encodeURIComponent(target.path),
          options,
        );
        if (live.ok) {
          const file = await live.json();
          if (typeof file.content === "string")
            return {
              text: file.content,
              copied: file.content,
              note: "Working file · Changes will be available after verification",
            };
        }
      }
      throw Error();
    };
    load()
      .then((value) => {
        if (!controller.signal.aborted) set({ target, value });
      })
      .catch(() => {
        if (!controller.signal.aborted) set({ target, error: "Source for this step is unavailable." });
      });
    return () => controller.abort();
  }, [target, inspect, working, ongoing, sid, revision]);
  if (working && studio.codeSelected === target.path && studio.codeContent !== null)
    return {
      value: { text: studio.codeContent, copied: studio.codeContent } as Source,
      error: undefined,
      retry: () => reload((x) => x + 1),
    };
  return {
    value: target && snapshot?.target === target ? snapshot.value : undefined,
    error: target && snapshot?.target === target ? snapshot.error : undefined,
    retry: () => reload((x) => x + 1),
  };
}
