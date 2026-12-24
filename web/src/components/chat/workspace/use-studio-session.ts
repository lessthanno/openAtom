import { useEffect } from "react";
import { type PublishState as PublishMenuState } from "../PublishMenu";
import type { StudioEditorTab } from "@/lib/studioUrl";
import { isUntitledStudioAppName, resolveStudioAppTitle } from "@/lib/studioAppTitle";
import { readPendingStudioPrompt } from "@/lib/studioPendingPrompt";
import { normalizeRuntimeState } from "@/lib/studioRuntimeState";
import { recoverInteraction, hasUnfinishedDiscussion } from "./interaction-recovery";
import { mergeStudioSessionHistory } from "@/lib/sessionSaveQueue";
import { prepareStudioActiveTurnHistory, shouldAutoStartPendingStudioPrompt } from "@/lib/studioRecovery";
import { type WebStudioProps, fetchWebStudioSession, stringValue } from "./session-data";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import { normalizeHistory } from "./session-history";
import { seedSessionHistoryRevision } from "./session-persistence";

export function useStudioSession(
  state: WebStudioProps & { initialTab: StudioEditorTab } & ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState>
) {
  const {
    initialPrompt,
    studioBasePath,
    serverSnapshot,
    router,
    sid,
    bootstrapped,
    restoreSidRef,
    verifiedPreviewRef,
    turnHadVerifiedPreviewRef,
    setLoading,
    dispatchLifecycle,
    raiseLocalProblem,
    setHistory,
    historyRef,
    activeTurnIdRef,
    cancelledTurnIdsRef,
    activeTurnStartedAtRef,
    setActiveTurnStartedAt,
    setBuiltAgent,
    builtAgentRef,
    hasRestorableSnapshotRef,
    setPhase,
    activeTab,
    setActiveTab,
    workspaceTabsReady,
    setAppName,
    setPublishState,
    lastPublishedStateRef,
    lastDeployedUrlRef,
    setIframeUrl,
    setPreviewReady,
    hydratingEditor,
    setHydratingEditor,
    setSessionLoadFailure,
    sessionLoadRetryKey,
    sessionLoadGenerationRef,
    setIsRestoring,
    setIsResumingLiveRun,
    setRuntimeSid,
    runtimeSidRef,
    setRuntimeState,
    setHasHydratedSession,
    iframeUrlRef,
    appNameRef,
    markWorkspaceEstablished,
    lastEventIdRef,
    pendingRequestRef,
    setFollowBuildStream,
    cancellationTurnIdRef,
    setTurnCancellationPendingState,
    sendRef,
    reopenSandboxRef,
    checkPreviewRuntimeRef,
    autoSent,
    setSystemNotice,
  } = state;

  useEffect(() => {
    // The source tab needs a generated app; wait for the saved session before deciding there is none.
    if (hydratingEditor) return;
    if (!workspaceTabsReady && activeTab === "code") {
      const timer = window.setTimeout(() => setActiveTab("preview"), 0);
      return () => window.clearTimeout(timer);
    }
    if (!studioBasePath) return;
    const nextPath = activeTab === "preview" ? studioBasePath : `${studioBasePath}/${activeTab}`;
    // history.replaceState keeps the URL in sync without re-running the
    // server component (router.replace would flash the layout on every tab).
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.replaceState(null, "", nextPath);
    }
  }, [activeTab, hydratingEditor, studioBasePath, workspaceTabsReady]);

  /* Boot: hydrate from the BuildSession row. In the JWT-only flow, Studio
     routes cannot fetch user-scoped data during SSR because the browser token
     lives in localStorage. When no serverSnapshot is provided, load it here
     through apiFetch so Authorization is attached client-side. */
  useEffect(() => {
    const controller = new AbortController();
    const generation = ++sessionLoadGenerationRef.current;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const resolvedSid = sid;
          if (!resolvedSid) {
            bootstrapped.current = true;
            setHydratingEditor(false);
            return;
          }

          let hydratedSnapshot = serverSnapshot ?? null;
          if (!hydratedSnapshot) {
            const loaded = await fetchWebStudioSession(resolvedSid, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
            if (generation !== sessionLoadGenerationRef.current) return;
            if (loaded.kind === "unauthorized") {
              setSessionLoadFailure({ status: 401, kind: "missing" });
              return;
            }
            if (loaded.kind === "forbidden" || loaded.kind === "missing") {
              router.replace("/");
              return;
            }
            if (loaded.kind === "error") {
              setSessionLoadFailure({ status: loaded.status, kind: "error" });
              setHydratingEditor(false);
              return;
            }
            hydratedSnapshot = loaded.snapshot;
          }

          if (generation !== sessionLoadGenerationRef.current) return;
          setSessionLoadFailure(null);

          const { history: hydratedHistory, runtime: normalizedRuntimeState } = recoverInteraction(
            resolvedSid, mergeStudioSessionHistory(normalizeHistory(hydratedSnapshot?.history), historyRef.current),
            normalizeRuntimeState(hydratedSnapshot?.runtimeState),
            hydratedSnapshot?.activeTurn ? hydratedSnapshot.activeTurnId : null
          );
          seedSessionHistoryRevision(resolvedSid, hydratedSnapshot?.historyRevision);
          hasRestorableSnapshotRef.current = hydratedSnapshot?.hasRestorableSnapshot === true;
          if (hasRestorableSnapshotRef.current) markWorkspaceEstablished();
          setHasHydratedSession(true);
          if (hydratedSnapshot?.runtimeSessionId) {
            runtimeSidRef.current = hydratedSnapshot.runtimeSessionId;
            setRuntimeSid(hydratedSnapshot.runtimeSessionId);
          }
          setRuntimeState(normalizedRuntimeState);
          const hydratedActiveTurnId = hydratedSnapshot?.activeTurn ? stringValue(hydratedSnapshot.activeTurnId) : "";
          const hydratedActiveTurnStartedAt =
            typeof hydratedSnapshot?.activeTurnStartedAt === "number" && Number.isFinite(hydratedSnapshot.activeTurnStartedAt)
              ? hydratedSnapshot.activeTurnStartedAt
              : null;
          const hydratedCancellingTurnId = hydratedSnapshot?.cancelling ? stringValue(hydratedSnapshot.cancellingTurnId) || hydratedActiveTurnId : "";
          const hydratedCancellationMatches = Boolean(hydratedActiveTurnId && hydratedCancellingTurnId && hydratedCancellingTurnId === hydratedActiveTurnId);
          let hydratedResumeHistory = hydratedHistory;
          if (hydratedActiveTurnId) {
            if (!turnHadVerifiedPreviewRef.current.has(hydratedActiveTurnId)) {
              turnHadVerifiedPreviewRef.current.set(hydratedActiveTurnId, verifiedPreviewRef.current);
            }
            const hydratedTurnAlreadyCancelled = hydratedResumeHistory.some(
              (message) => message.role === "assistant" && message.turnId === hydratedActiveTurnId && message.turnStatus === "cancelled"
            );
            if (hydratedTurnAlreadyCancelled) {
              cancelledTurnIdsRef.current.add(hydratedActiveTurnId);
              activeTurnIdRef.current = null;
              activeTurnStartedAtRef.current = null;
            } else {
              activeTurnIdRef.current = hydratedActiveTurnId;
              activeTurnStartedAtRef.current = hydratedActiveTurnStartedAt;
              hydratedResumeHistory = prepareStudioActiveTurnHistory(hydratedResumeHistory, hydratedActiveTurnId, hydratedActiveTurnStartedAt);
            }
          }
          historyRef.current = hydratedResumeHistory;
          setHistory(hydratedResumeHistory);
          const firstUserPrompt = hydratedResumeHistory.find((message) => message.role === "user")?.content;
          const hydratedTitle = resolveStudioAppTitle({
            builtAgentName: hydratedSnapshot?.builtAgent?.name,
            sessionTitle: hydratedSnapshot?.title,
            firstUserPrompt,
          });
          if (!isUntitledStudioAppName(hydratedTitle)) {
            appNameRef.current = hydratedTitle;
            setAppName(hydratedTitle);
          }
          const hydratedTurnAlreadyCancelled = Boolean(
            hydratedActiveTurnId &&
            hydratedResumeHistory.some(
              (message) => message.role === "assistant" && message.turnId === hydratedActiveTurnId && message.turnStatus === "cancelled"
            )
          );
          if (hydratedTurnAlreadyCancelled && hydratedActiveTurnId) {
            dispatchLifecycle({ type: "turn-terminal", turnId: hydratedActiveTurnId, status: "cancelled" });
            cancellationTurnIdRef.current = null;
            setActiveTurnStartedAt(null);
            setTurnCancellationPendingState(false);
            setFollowBuildStream(false);
            setLoading(false);
            setIsResumingLiveRun(false);
            setPhase("");
          } else if (hydratedActiveTurnId) {
            dispatchLifecycle({
              type: "runtime-turn-synced",
              activeTurnId: hydratedActiveTurnId,
              cancellingTurnId: hydratedCancellationMatches ? hydratedActiveTurnId : null,
            });
            cancellationTurnIdRef.current = hydratedCancellationMatches ? hydratedActiveTurnId : null;
            setActiveTurnStartedAt(hydratedActiveTurnStartedAt);
            setTurnCancellationPendingState(hydratedCancellationMatches);
            setFollowBuildStream(!hydratedCancellationMatches);
            setLoading(!hydratedCancellationMatches);
            setIsResumingLiveRun(!hydratedCancellationMatches);
            setPhase(hydratedCancellationMatches ? "Stopping build…" : "Reconnecting to build…");
          } else {
            dispatchLifecycle({ type: "runtime-turn-synced", activeTurnId: null, cancellingTurnId: null });
            cancellationTurnIdRef.current = null;
            setTurnCancellationPendingState(false);
          }
          pendingRequestRef.current = normalizedRuntimeState.pendingQuestion?.requestId ?? null;
          if (typeof normalizedRuntimeState.lastEventId === "number" && normalizedRuntimeState.lastEventId > 0) {
            lastEventIdRef.current = normalizedRuntimeState.lastEventId;
          }
          if (hydratedSnapshot?.builtAgent) {
            // Hydration and Preview restore run in the same task. React state is
            // intentionally asynchronous, so update the imperative restore
            // source before scheduling the state render. Otherwise a completed
            // BuildSession with a real AppSnapshot can briefly look unbuilt and
            // incorrectly show "No code was created in the previous build".
            builtAgentRef.current = hydratedSnapshot.builtAgent;
            const persistedBuiltUrl = hydratedSnapshot.builtAgent.url;
            const hasStableBuiltUrl = Boolean(persistedBuiltUrl && !/\.e2b\.app\b/.test(persistedBuiltUrl));
            // Never trust the DB-cached `runtimeState.previewUrl` — it survives
            // the 5h E2B TTL while the sandbox itself is reaped. The editor
            // preview must come from restored E2B source, not the published Fly app.
            if (hasStableBuiltUrl) {
              const restoredPs: PublishMenuState = { phase: "published", url: persistedBuiltUrl };
              lastPublishedStateRef.current = restoredPs;
              lastDeployedUrlRef.current = persistedBuiltUrl;
              setPublishState(restoredPs);
              iframeUrlRef.current = "/";
              setIframeUrl("/");
              setPreviewReady(false);
            } else {
              iframeUrlRef.current = "/";
              setIframeUrl("/");
              setPreviewReady(false);
            }
            setBuiltAgent({ ...hydratedSnapshot.builtAgent, name: hydratedTitle });
            markWorkspaceEstablished();
          }
          bootstrapped.current = true;
          const priorHistory = hydratedResumeHistory;
          const lastUserMessage = [...priorHistory]
            .reverse()
            .find((m) => m?.role === "user")
            ?.content?.trim();
          const hasAssistantHistory = priorHistory.some((m) => m?.role === "assistant");
          const persistedAgentId = hydratedSnapshot?.builtAgent?.id ?? "";
          const hasPersistedBuild = Boolean(persistedAgentId);
          const hasRecoverableSource = hasPersistedBuild || hydratedSnapshot?.hasRestorableSnapshot === true;
          const urlInitialPrompt = initialPrompt?.trim() ?? "";
          const storageInitialPrompt =
            !urlInitialPrompt && !autoSent.current && !hasPersistedBuild && (!hasAssistantHistory || !lastUserMessage)
              ? readPendingStudioPrompt(resolvedSid)
              : null;
          const pendingInitialPrompt = urlInitialPrompt || storageInitialPrompt || "";
          const shouldAutoRestoreFromPersisted = hasRecoverableSource && !hydratedSnapshot?.runtimeSessionId;
          const shouldBootstrapPreview = hasRecoverableSource && !pendingInitialPrompt;
          const shouldAutoStartInitialBuild = shouldAutoStartPendingStudioPrompt({
            pendingInitialPrompt,
            hasAssistantHistory,
            hasPersistedBuild,
            hasRestorableSnapshot: hasRecoverableSource,
          });
          if (shouldBootstrapPreview) {
            const bootLine = hydratedSnapshot?.runtimeSessionId ? "Connecting to sandbox…" : "Opening sandbox + restoring source…";
            iframeUrlRef.current = "/";
            setIframeUrl("/");
            setPreviewReady(false);
            setIsRestoring(true);
            setPhase(bootLine);
            setSystemNotice(bootLine);
          }
          setHydratingEditor(false);
          if (!shouldAutoStartInitialBuild && !hydratedActiveTurnId && hasUnfinishedDiscussion(priorHistory) &&
              (!hasRecoverableSource || priorHistory.at(-1)?.planDraft?.status === "awaiting_approval")) {
            raiseLocalProblem({
              code: "DISCUSSION_INTERRUPTED",
              owner: "transport",
              surface: "composer",
              title: "Planning was interrupted",
              message: hasRecoverableSource
                ? "This plan was interrupted. Retry to request a new plan before editing."
                : "This conversation stopped before the app was built. Retry your request to continue.",
              action: "retry-turn",
            });
          } else if (!shouldAutoStartInitialBuild && !hydratedActiveTurnId && priorHistory.at(-1)?.role === "user") {
            // The request was refused (quota, configuration, network) before the reload.
            raiseLocalProblem({
              code: "TURN_NOT_STARTED",
              owner: "transport",
              surface: "composer",
              title: "This request has not started",
              message: "This request has not started. You can retry now.",
              action: "retry-turn",
            });
          }
          if (shouldAutoStartInitialBuild && !autoSent.current) {
            const promptText = pendingInitialPrompt;
            const promptAlreadyInHistory = lastUserMessage === promptText;
            if (promptText) {
              setHistory((prev) => {
                const last = prev[prev.length - 1];
                if (last?.role === "user" && last.content.trim() === promptText) return prev;
                return [
                  ...prev,
                  {
                    role: "user",
                    content: promptText,
                  },
                ];
              });
            }
            autoSent.current = true;
            void sendRef.current?.(promptText, {
              allowPendingDuplicate: promptAlreadyInHistory,
              suppressUserMessage: promptAlreadyInHistory,
            });
          } else if (hasRecoverableSource && activeTurnIdRef.current && pendingRequestRef.current && !autoSent.current) {
            // The running turn owns the sandbox. Probe it by app ID even if
            // hydration has no live runtime ID yet; do not request a restore.
            void checkPreviewRuntimeRef.current?.("mount");
          } else if (restoreSidRef.current && !autoSent.current && !hydratedSnapshot?.runtimeSessionId) {
            // /apps "Open editor" → no message, no history: quietly boot a sandbox
            // and restore the latest AppSnapshot so Preview + Code have real data.
            autoSent.current = true;
            void reopenSandboxRef.current?.();
          } else if (shouldAutoRestoreFromPersisted && !autoSent.current) {
            // Pass BuildSession.id (sid) — backend's Path 1 finds the latest
            // AppSnapshot via `buildSessionId`, which is canonical truth.
            restoreSidRef.current = sid;
            autoSent.current = true;
            void reopenSandboxRef.current?.();
          } else if (hasRecoverableSource && hydratedSnapshot?.runtimeSessionId && !autoSent.current) {
            void checkPreviewRuntimeRef.current?.("mount");
          }
        } catch (loadError) {
          if (controller.signal.aborted) return;
          if (generation !== sessionLoadGenerationRef.current) return;
          console.error("[studio] Failed to hydrate editor session", loadError);
          setHydratingEditor(false);
          setSessionLoadFailure({ status: 503, kind: "error" });
        }
      })();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionLoadRetryKey]);
}
