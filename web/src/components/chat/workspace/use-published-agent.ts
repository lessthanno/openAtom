import { useRef, useEffect } from "react";
import type { StudioEditorTab } from "@/lib/studioUrl";
import { type WebStudioProps } from "./session-data";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";

export function usePublishedAgent(
  state: WebStudioProps & { initialTab: StudioEditorTab } & ReturnType<typeof useSessionState> & ReturnType<typeof useWorkspaceState>
) {
  const { serverSnapshot, builtAgent, setPublishState, restorePublishedStateIfKnown } = state;

  /* Reset publish state on new agent — but skip the very first run when
     builtAgent was already hydrated from serverSnapshot (the boot effect
     sets publishState based on persisted URL; we must not clobber it). */
  const prevBuiltAgentIdRef = useRef<string | undefined>(serverSnapshot?.builtAgent?.id);
  useEffect(() => {
    const prevId = prevBuiltAgentIdRef.current;
    prevBuiltAgentIdRef.current = builtAgent?.id;
    // Only reset when the agent truly changes (not on mount).
    if (prevId === builtAgent?.id) return;
    if (!prevId) return; // first mount — skip
    if (restorePublishedStateIfKnown()) return;
    setPublishState({ phase: "idle" });
  }, [builtAgent?.id, restorePublishedStateIfKnown]);
}
