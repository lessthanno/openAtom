import { useCallback } from "react";
import { type PublishState as PublishMenuState } from "../PublishMenu";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import { type AppDeployFrame, mapDeployPhaseToPublishState, isPublishUnconfigured, toPublishFailureState } from "./publish-state";
import { phaseToDisplayText, ANSI_ESCAPE_RE } from "./studio-runtime";
import { toErrorString } from "./studio-errors";

export function useDeployFrames(
  state: ReturnType<typeof useSessionState> & ReturnType<typeof useWorkspaceState> & ReturnType<typeof usePreviewState> & ReturnType<typeof useTurnState>
) {
  const {
    dispatchLifecycle,
    raiseLocalProblem,
    setBuiltAgent,
    setPhase,
    setPublishState,
    lastPublishedStateRef,
    lastDeployedUrlRef,
    previewStatusSeqRef,
    publishInFlightRef,
    preserveLoadedPreviewDuringRestart,
    setLogLines,
    schedulePreviewStatusPoll,
  } = state;
  const applyDeployFrame = useCallback(
    (j: AppDeployFrame): { deployed?: boolean; cancelled?: boolean; error?: boolean } => {
      if (j.cancelled || j.phase === "cancelled" || j.deployed || j.error) {
        previewStatusSeqRef.current += 1;
        schedulePreviewStatusPoll(1_000);
      }
      if (j.phase) {
        if (["pausing-preview", "prebuilding"].includes(j.phase) && publishInFlightRef.current !== "releasing") {
          preserveLoadedPreviewDuringRestart("publishing");
        }
        // Packaging follows the preview restart attempt, even if that attempt failed.
        // Only a successful runtime probe can make the retained document interactive.
        const nextState = mapDeployPhaseToPublishState(j.phase);
        if (nextState?.phase === "publishing" && publishInFlightRef.current !== "releasing") {
          if (publishInFlightRef.current) publishInFlightRef.current = "releasing";
          schedulePreviewStatusPoll(0);
        }
        setPhase(phaseToDisplayText(j.phase, j.message));
        if (nextState) setPublishState(nextState);
        const phaseLine = j.message || phaseToDisplayText(j.phase);
        if (phaseLine) {
          setLogLines((prev) => [...prev, `[deploy] ${phaseLine}`].slice(-400));
        }
      }
      if (j.log) {
        const clean = j.log.replace(ANSI_ESCAPE_RE, "").trimEnd();
        if (clean) {
          setLogLines((prev) => [...prev, ...clean.split("\n").map((line) => `[deploy] ${line}`)].slice(-400));
        }
      }
      if (j.cancelled || j.phase === "cancelled") {
        setPublishState(lastPublishedStateRef.current ?? { phase: "idle" });
        setPhase("");
        setLogLines((prev) => [...prev, "[deploy] Deploy cancelled."].slice(-400));
        return { cancelled: true };
      }
      if (j.deployed) {
        lastDeployedUrlRef.current = j.deployed.url;
        setBuiltAgent((prev) => (prev ? { ...prev, url: j.deployed!.url } : prev));
        const nextPublished: PublishMenuState = { phase: "published", url: j.deployed.url };
        lastPublishedStateRef.current = nextPublished;
        setPublishState(nextPublished);
        setLogLines((prev) => [...prev, `✓ Deployed: ${j.deployed!.url}`].slice(-400));
        return { deployed: true };
      }
      if (j.error) {
        const errText = toErrorString(j.error);
        if (!isPublishUnconfigured(errText)) raiseLocalProblem({
          code: "PUBLISH_FAILED",
          owner: "publish",
          surface: "publish",
          title: "Publish failed",
          message: errText,
          action: "retry-publish",
        });
        dispatchLifecycle({ type: "publish-state", publish: "failed" });
        setPublishState(toPublishFailureState(errText));
        return { error: true };
      }
      return {};
    },
    [preserveLoadedPreviewDuringRestart, raiseLocalProblem, schedulePreviewStatusPoll]
  );
  return { applyDeployFrame };
}
