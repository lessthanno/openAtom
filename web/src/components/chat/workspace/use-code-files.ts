import { useLayoutEffect } from "react";
import { apiFetch } from "@/lib/apiUrl";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useReopenSandbox } from "./use-reopen-sandbox";
import { type FileMeta } from "./session-data";
import { decodeStudioFilePayload } from "./studio-errors";

export function useCodeFiles(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useReopenSandbox>
) {
  const {
    sid,
    restoreSidRef,
    reopenInFlightRef,
    builtAgentId,
    activeTab,
    h5Sheet,
    fileSheetOpen,
    previewVersion,
    lifecycle,
    isRestoring,
    skillMd,
    setSkillMd,
    runtimeSid,
    setCodeFiles,
    codeSelected,
    setCodeSelected,
    setCodeContent,
    postInFlight,
    autoSent,
    codeReopenRef,
    reopenSandbox,
  } = state;

  // A successful edit need not remount Preview or change the selected path.
  // Bind both reads to the completed turn, even when the runtime ID is stable.
  const completedTurn = lifecycle.attempt.execution === "completed" ? lifecycle.attempt.turnId : undefined;
  const visible = activeTab === "code" || h5Sheet === "code";
  const fileVisible = visible || fileSheetOpen;
  const codeSourceSid = sid || runtimeSid || (/^s_[a-f0-9]{16}$/i.test(builtAgentId ?? "") ? builtAgentId : null);

  /* Code tab: fetch generated file list from /api/app/session/[sid]/files. */
  useLayoutEffect(() => {
    setCodeFiles((files) => (files.length ? [] : files));
    if (!visible) return;
    if (!codeSourceSid) {
      // Published apps with a stable deployedUrl have no live sandbox —
      // bootstrap skips auto-reopen because Preview can render the deployed
      // URL directly. Code tab needs a sandbox to read source, so we reopen
      // from the latest AppSnapshot on demand.
      const canReopen =
        !codeReopenRef.current && !autoSent.current && reopenInFlightRef.current === null && !isRestoring && !postInFlight && Boolean(sid || builtAgentId);
      if (canReopen) {
        codeReopenRef.current = true;
        restoreSidRef.current = sid || builtAgentId;
        autoSent.current = true;
        void reopenSandbox();
      }
      const timer = window.setTimeout(() => {
        setCodeSelected(null);
        setSkillMd(
          isRestoring || canReopen
            ? "# Restoring from the latest source snapshot\n# File list will appear here in a few seconds"
            : "# No generated code yet\n# Describe the app you want in chat"
        );
      }, 0);
      return () => window.clearTimeout(timer);
    }
    // Re-fetch when `isRestoring` flips off so the Code tree refreshes the
    // instant the restored sandbox comes online.
    const controller = new AbortController();
    const { signal } = controller;
    // Service exposes GET /api/app/session/:sid/files (list or read via ?path)
    apiFetch(`/api/app/session/${encodeURIComponent(codeSourceSid)}/files`, { signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<{ files: FileMeta[] }>;
      })
      .then((d) => {
        if (signal.aborted) return;
        const files = d.files ?? [];
        const hasSkillInFs = files.some((f) => /^skill\.md$/i.test(f.path));
        const withVirtualSkill = !hasSkillInFs && skillMd?.trim() ? [{ path: "SKILL.md", size: skillMd.length }, ...files] : files;
        setCodeFiles(withVirtualSkill);
        // Auto-select only when no file is currently selected — otherwise a
        // user who clicked a specific file chip (e.g. SKILL.md from the
        // Engineer bubble, or frontend/src/App.tsx from impl) would have their
        // selection immediately overwritten by this fetch's default pick.
        setCodeSelected((prev) => {
          if (prev && withVirtualSkill.some((f) => f.path === prev)) return prev;
          const appFile = ["frontend/src/App.vue", "frontend/src/App.svelte", "frontend/src/app.component.ts", "frontend/src/App.tsx", "frontend/src/render.js", "app/page.tsx"]
            .map((path) => withVirtualSkill.find((f) => f.path === path))
            .find(Boolean);
          const skillFile = withVirtualSkill.find((f) => /^skill\.md$/i.test(f.path));
          return appFile?.path ?? skillFile?.path ?? withVirtualSkill[0]?.path ?? null;
        });
      })
      .catch((err) => {
        if (!signal.aborted) setSkillMd(`# Load failed: ${err instanceof Error ? err.message : "unknown"}`);
      });
    return () => {
      controller.abort();
    };
  }, [visible, completedTurn, codeSourceSid, runtimeSid, previewVersion, isRestoring, skillMd, builtAgentId, sid, postInFlight, reopenSandbox]);

  /* Load selected file's content */
  useLayoutEffect(() => {
    setCodeContent(null);
    if (!fileVisible || !codeSelected || !codeSourceSid) return;
    if (/^skill\.md$/i.test(codeSelected) && skillMd?.trim()) {
      setCodeContent(skillMd);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    apiFetch(`/api/app/session/${encodeURIComponent(codeSourceSid)}/files?path=${encodeURIComponent(codeSelected)}`, { signal, cache: "no-store" })
      .then(async (response) => ({ ok: response.ok, payload: (await response.json()) as unknown }))
      .then(({ ok, payload }) => {
        if (!signal.aborted) setCodeContent(decodeStudioFilePayload(payload, ok));
      })
      .catch((err) => {
        if (!signal.aborted) setCodeContent(`// ${err instanceof Error ? err.message : "read failed"}`);
      });
    return () => controller.abort();
  }, [fileVisible, completedTurn, codeSelected, codeSourceSid, runtimeSid, previewVersion, isRestoring, skillMd, setCodeContent]);
}
