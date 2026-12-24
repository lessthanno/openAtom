import { useEffect } from "react";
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
    viewedVersionId,
    activeTab,
    h5Sheet,
    previewVersion,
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

  /* Code tab: fetch generated file list from /api/app/session/[sid]/files. */
  useEffect(() => {
    if (viewedVersionId || (activeTab !== "code" && h5Sheet !== "code")) return;
    const codeSourceSid = sid ?? runtimeSid ?? (/^s_[a-f0-9]{16}$/i.test(builtAgentId ?? "") ? builtAgentId : null);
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
        setCodeFiles([]);
        setCodeSelected(null);
        setCodeContent(null);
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
    let cancelled = false;
    // Service exposes GET /api/app/session/:sid/files (list or read via ?path)
    apiFetch(`/api/app/session/${encodeURIComponent(codeSourceSid)}/files`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<{ files: FileMeta[] }>;
      })
      .then((d) => {
        if (cancelled) return;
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
          const appFile = withVirtualSkill.find((f) => f.path === "frontend/src/App.tsx") ?? withVirtualSkill.find((f) => f.path === "app/page.tsx");
          const skillFile = withVirtualSkill.find((f) => /^skill\.md$/i.test(f.path));
          return appFile?.path ?? skillFile?.path ?? withVirtualSkill[0]?.path ?? null;
        });
      })
      .catch((err) => {
        if (!cancelled) setSkillMd(`# Load failed: ${err instanceof Error ? err.message : "unknown"}`);
      });
    return () => {
      cancelled = true;
    };
  }, [viewedVersionId, activeTab, h5Sheet, runtimeSid, previewVersion, isRestoring, skillMd, builtAgentId, sid, postInFlight, reopenSandbox]);

  /* Load selected file's content */
  useEffect(() => {
    if (viewedVersionId) return;
    if (!codeSelected) {
      const timer = window.setTimeout(() => setCodeContent(null), 0);
      return () => window.clearTimeout(timer);
    }
    const codeSourceSid = sid ?? runtimeSid ?? (/^s_[a-f0-9]{16}$/i.test(builtAgentId ?? "") ? builtAgentId : null);
    if (!codeSourceSid) {
      const timer = window.setTimeout(() => setCodeContent(null), 0);
      return () => window.clearTimeout(timer);
    }
    if (/^skill\.md$/i.test(codeSelected) && skillMd?.trim()) {
      const timer = window.setTimeout(() => setCodeContent(skillMd), 0);
      return () => window.clearTimeout(timer);
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setCodeContent(null);
      apiFetch(`/api/app/session/${encodeURIComponent(codeSourceSid)}/files?path=${encodeURIComponent(codeSelected)}`)
        .then(async (response) => ({ ok: response.ok, payload: (await response.json()) as unknown }))
        .then(({ ok, payload }) => {
          if (!cancelled) setCodeContent(decodeStudioFilePayload(payload, ok));
        })
        .catch((err) => {
          if (!cancelled) setCodeContent(`// ${err instanceof Error ? err.message : "read failed"}`);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [viewedVersionId, codeSelected, sid, runtimeSid, builtAgentId, skillMd]);
}
