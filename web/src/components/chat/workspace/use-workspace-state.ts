import { useState, useRef, useEffect, useCallback } from "react";
import { useToast } from "@/components/ui";
import { type PublishState as PublishMenuState } from "../PublishMenu";
import type { StudioEditorTab } from "@/lib/studioUrl";
import { resolveStudioAppTitle } from "@/lib/studioAppTitle";
import { studioProblemToChatProblem, studioProblemFromApiFailure, type StudioProblem } from "@/lib/studioLifecycle";
import { type WebStudioProps } from "./session-data";
import type { useSessionState } from "./use-session-state";
import { isMobileStudioViewport, STUDIO_SYSTEM_AGENT } from "./studio-runtime";
import { normalizeHistory } from "./session-history";
import { stableUrlFromPublishState, stablePublishedUrl, isBusyPublishState } from "./publish-state";

export function useWorkspaceState(state: WebStudioProps & { initialTab: StudioEditorTab } & ReturnType<typeof useSessionState>) {
  const { initialTab, serverSnapshot, lifecycleRef, raiseStudioProblem, setHistory, builtAgentRef, setChatOpen } = state;
  const appendProblemMessage = useCallback(
    (problem: StudioProblem) => {
      if (!isMobileStudioViewport()) setChatOpen(true);
      raiseStudioProblem(problem);
      setHistory((prev) => {
        const chatProblem = studioProblemToChatProblem(problem);
        const existingIndex = prev.findIndex((message) => message.problem?.id === problem.id);
        if (existingIndex >= 0) {
          return prev.map((message, index) => (index === existingIndex ? { ...message, content: "", problem: chatProblem } : message));
        }
        return [...prev, { role: "assistant", content: "", agent: STUDIO_SYSTEM_AGENT, problem: chatProblem }];
      });
    },
    [raiseStudioProblem]
  );
  const showProblemMessage = useCallback(
    (message: string, code?: string) => {
      const problem = studioProblemFromApiFailure({
        code: code ?? "AGENT_REQUEST_FAILED",
        message,
        attemptId: lifecycleRef.current.attempt.attemptId,
        turnId: lifecycleRef.current.attempt.turnId,
      });
      appendProblemMessage(problem);
    },
    [appendProblemMessage]
  );
  const toast = useToast();
  const [viewedVersionId, setViewedVersionId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<StudioEditorTab>(initialTab);
  const [h5Sheet, setH5Sheet] = useState<"code" | null>(null);
  const [workspaceTabsReady, setWorkspaceTabsReady] = useState<boolean>(() => Boolean(serverSnapshot?.hasRestorableSnapshot || serverSnapshot?.builtAgent));
  const workspaceEstablishedRef = useRef(Boolean(serverSnapshot?.hasRestorableSnapshot || serverSnapshot?.builtAgent));
  const [previewVersion, setPreviewVersion] = useState(0);
  const [previewRefreshing, setPreviewRefreshing] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<"desktop" | "mobile">("desktop");
  const previewRefreshTimerRef = useRef<number | null>(null);
  const clearPreviewRefreshTimer = useCallback(() => {
    if (previewRefreshTimerRef.current !== null) {
      window.clearTimeout(previewRefreshTimerRef.current);
      previewRefreshTimerRef.current = null;
    }
  }, []);
  const finishPreviewRefresh = useCallback(() => {
    clearPreviewRefreshTimer();
    setPreviewRefreshing(false);
  }, [clearPreviewRefreshTimer]);
  const [streamRestartKey, setStreamRestartKey] = useState(0);
  const [appName, setAppName] = useState(() =>
    resolveStudioAppTitle({
      builtAgentName: serverSnapshot?.builtAgent?.name,
      sessionTitle: serverSnapshot?.title,
      firstUserPrompt: normalizeHistory(serverSnapshot?.history).find((message) => message.role === "user")?.content,
    })
  );
  // App name editing removed — AppBar's WorkspaceIdentity shows it read-only.
  const [publishState, setPublishState] = useState<PublishMenuState>({ phase: "idle" });
  const publishStateRef = useRef<PublishMenuState>({ phase: "idle" });
  useEffect(() => {
    publishStateRef.current = publishState;
  }, [publishState]);
  const [unpublishing, setUnpublishing] = useState(false);
  const publishInFlightRef = useRef(false);
  const deployAbortRef = useRef<AbortController | null>(null);
  const deployCancelRequestedRef = useRef(false);
  const deployCancelInFlightRef = useRef(false);
  const deployStreamLastIdRef = useRef<Record<string, number>>({});
  // Snapshot of the last successfully published state — used to restore after a cancelled re-publish.
  const lastPublishedStateRef = useRef<PublishMenuState | null>(null);
  const lastDeployedUrlRef = useRef<string | null>(null);
  const restorePublishedStateIfKnown = useCallback(() => {
    const url =
      stableUrlFromPublishState(lastPublishedStateRef.current) ||
      stablePublishedUrl(lastDeployedUrlRef.current) ||
      stablePublishedUrl(builtAgentRef.current?.url);
    if (!url) return false;

    const next: PublishMenuState = { phase: "published", url };
    lastPublishedStateRef.current = next;
    lastDeployedUrlRef.current = url;
    setPublishState((prev) => {
      if (isBusyPublishState(prev)) return prev;
      if (prev.phase === "published" && prev.url === url) return prev;
      return next;
    });
    return true;
  }, []);
  // Initial iframe URL is always the placeholder "/", never `runtimeState.previewUrl`.
  // E2B sandboxes have a 5h TTL, so a stored previewUrl is frequently stale. Trusting
  // it here would render an iframe pointed at a dead sandbox. Runtime health
  // checks below are the only place that can promote an E2B URL into the iframe.
  return {
    appendProblemMessage,
    showProblemMessage,
    toast,
    viewedVersionId,
    setViewedVersionId,
    activeTab,
    setActiveTab,
    h5Sheet,
    setH5Sheet,
    workspaceTabsReady,
    setWorkspaceTabsReady,
    workspaceEstablishedRef,
    previewVersion,
    setPreviewVersion,
    previewRefreshing,
    setPreviewRefreshing,
    previewDevice,
    setPreviewDevice,
    previewRefreshTimerRef,
    clearPreviewRefreshTimer,
    finishPreviewRefresh,
    streamRestartKey,
    setStreamRestartKey,
    appName,
    setAppName,
    publishState,
    setPublishState,
    publishStateRef,
    unpublishing,
    setUnpublishing,
    publishInFlightRef,
    deployAbortRef,
    deployCancelRequestedRef,
    deployCancelInFlightRef,
    deployStreamLastIdRef,
    lastPublishedStateRef,
    lastDeployedUrlRef,
    restorePublishedStateIfKnown,
  };
}
