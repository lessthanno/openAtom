"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/apiUrl";

type Resource<T> = { data: T | null; failed: boolean };

/** Loads one read-only project resource and reloads it whenever `refreshKey` changes. */
export function useAppResource<T>(path: string | null, refreshKey: unknown, pollMs = 0): Resource<T> & { reload: () => void } {
  const [resource, setResource] = useState<Resource<T>>({ data: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const response = await apiFetch(path, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as T;
        if (!controller.signal.aborted) setResource({ data, failed: false });
      } catch {
        // Keep the last good data on screen; a failed refresh only adds a retry hint.
        if (!controller.signal.aborted) setResource((current) => ({ ...current, failed: true }));
      }
      if (pollMs > 0 && !controller.signal.aborted) timer = window.setTimeout(() => void load(), pollMs);
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [path, refreshKey, pollMs, attempt]);

  return { ...resource, reload };
}
