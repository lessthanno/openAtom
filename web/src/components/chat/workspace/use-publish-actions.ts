import { type PublishState as PublishMenuState } from "../PublishMenu";
import { apiFetch } from "@/lib/apiUrl";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useDeployFrames } from "./use-deploy-frames";
import { isBusyPublishState, isPublishUnconfigured, toPublishFailureState, type AppDeployFrame } from "./publish-state";
import { phaseToDisplayText } from "./studio-runtime";
import { toErrorString } from "./studio-errors";

export function usePublishActions(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useDeployFrames>
) {
  const {
    sidRef,
    dispatchLifecycle,
    raiseLocalProblem,
    clearStudioProblems,
    setBuiltAgent,
    builtAgentRef,
    setPhase,
    publishState,
    setPublishState,
    publishStateRef,
    setUnpublishing,
    publishInFlightRef,
    deployAbortRef,
    deployCancelRequestedRef,
    deployCancelInFlightRef,
    lastPublishedStateRef,
    lastDeployedUrlRef,
    previewStatusSeqRef,
    setPreviewReady,
    previewReadyRef,
    setPreviewPauseReason,
    isRestoring,
    setIsRestoring,
    runtimeSid,
    runtimeSidRef,
    preserveLoadedPreviewDuringRestart,
    setLogLines,
    schedulePreviewStatusPoll,
    applyDeployFrame,
  } = state;
  async function publishAgent() {
    if (publishInFlightRef.current || deployCancelInFlightRef.current || isBusyPublishState(publishStateRef.current)) return;
    // Give the user a visible reason instead of a silent no-op when the
    // sandbox hasn't booted yet (reopen still in flight, e.g. just clicked
    // the /apps card). Publish needs a live sandbox to tar / deploy from.
    if (!runtimeSid) {
      raiseLocalProblem({
        code: "PUBLISH_RUNTIME_UNAVAILABLE",
        owner: "publish",
        surface: "publish",
        title: "Cannot publish yet",
        message: isRestoring ? "Preview is still restoring. You can publish after it reconnects." : "Generate or restore this app before publishing.",
        action: "retry-publish",
      });
      return;
    }
    // Capture current published state so Cancel can restore it.
    if (publishState.phase === "published") {
      lastPublishedStateRef.current = publishState;
    }
    setLogLines((prev) => [...prev.filter((line) => !line.startsWith("[deploy]")), "[deploy] Starting publish…"].slice(-400));
    setPublishState({ phase: "checking" });
    clearStudioProblems("publish");
    dispatchLifecycle({ type: "publish-state", publish: "publishing" });
    setPhase(phaseToDisplayText("publish-checking"));
    deployCancelRequestedRef.current = false;
    publishInFlightRef.current = "building";
    preserveLoadedPreviewDuringRestart("publishing");
    const deployAbort = new AbortController();
    deployAbortRef.current = deployAbort;
    const appRef = sidRef.current || runtimeSid;
    try {
      const res = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/deploy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: deployAbort.signal,
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        const errText = toErrorString(d.error, "Publish failed");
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
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) {
        setPublishState({ phase: "error", message: "This browser does not support streaming reads" });
        return;
      }
      const dec = new TextDecoder();
      let buf = "";
      let gotDeployed = false;
      outer: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) {
          if (!l.startsWith("data: ")) continue;
          const p = l.slice(6);
          if (p === "[DONE]") break outer;
          try {
            const j = JSON.parse(p) as AppDeployFrame;
            if (j.error) {
              if (deployCancelRequestedRef.current) return;
            }
            const result = applyDeployFrame(j);
            if (result.deployed) gotDeployed = true;
            if (result.cancelled) return;
            if (result.error) {
              return;
            }
          } catch {
            /* ignore */
          }
        }
      }
      if (!gotDeployed) {
        if (deployCancelRequestedRef.current) return;
        raiseLocalProblem({
          code: "PUBLISH_STREAM_ENDED",
          owner: "publish",
          surface: "publish",
          title: "Publish did not finish",
          message: "The connection ended before the publish result was confirmed. Publish again.",
          action: "retry-publish",
        });
        dispatchLifecycle({ type: "publish-state", publish: "failed" });
        setPublishState({ phase: "error", message: "Publish ended before it finished" });
      }
    } catch (cause) {
      if (deployCancelRequestedRef.current) return;
      raiseLocalProblem({
        code: "PUBLISH_NETWORK_ERROR",
        owner: "publish",
        surface: "publish",
        title: "Publish connection interrupted",
        message: "The app is unchanged. Publish again when the network is stable.",
        action: "retry-publish",
        technicalDetails: cause instanceof Error ? cause.message : undefined,
      });
      dispatchLifecycle({ type: "publish-state", publish: "failed" });
      setPublishState({ phase: "error", message: "Network error" });
    } finally {
      publishInFlightRef.current = false;
      previewStatusSeqRef.current += 1;
      if (deployAbortRef.current === deployAbort) deployAbortRef.current = null;
      setPhase("");
      // Publish outcome does not prove Preview availability. Recheck even
      // after cancellation/failure so a retained document can become usable.
      schedulePreviewStatusPoll(1_000);
    }
  }

  async function cancelDeploy() {
    if (deployCancelInFlightRef.current) return;
    const currentSid = runtimeSidRef.current;
    const appRef = sidRef.current || currentSid;
    deployCancelInFlightRef.current = true;
    previewStatusSeqRef.current += 1;
    previewReadyRef.current = false;
    setPreviewReady(false);
    setIsRestoring(true);
    setPreviewPauseReason("publishing");
    deployCancelRequestedRef.current = true;
    deployAbortRef.current?.abort();

    const prev = lastPublishedStateRef.current;
    setPublishState(prev ?? { phase: "idle" });
    setPhase("");
    setLogLines((lines) => [...lines, "[deploy] Cancelling publish and restoring preview…"].slice(-400));

    try {
      if (!appRef) return;
      const res = await apiFetch(`/api/app/${encodeURIComponent(appRef)}/deploy-cancel`, {
        method: "POST",
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: unknown; message?: unknown };
        const detail = toErrorString(d.error ?? d.message, res.statusText || "Cleanup after cancel did not finish");
        setLogLines((lines) => [...lines, `[deploy] Cleanup after cancel did not finish: ${detail}`].slice(-400));
        return;
      }
      // Cancellation acknowledgement is not a readiness probe. Keep the old
      // document (including inputs/scroll); /status will verify and unlock it,
      // or navigate naturally if recovery produces a different URL.
      setLogLines((lines) => [...lines, "[deploy] Publish cancelled. Checking preview…"].slice(-400));
    } catch (error) {
      setLogLines((lines) =>
        [...lines, `[deploy] Cleanup after cancel did not finish: ${error instanceof Error ? error.message : "Network error"}`].slice(-400)
      );
    } finally {
      deployCancelInFlightRef.current = false;
      previewStatusSeqRef.current += 1;
      schedulePreviewStatusPoll(1_000);
    }
  }

  async function unpublishAgent() {
    const ref = sidRef.current ?? runtimeSidRef.current ?? builtAgentRef.current?.id;
    if (!ref) return;
    setUnpublishing(true);
    clearStudioProblems("publish");
    dispatchLifecycle({ type: "publish-state", publish: "taking-offline" });
    try {
      const res = await apiFetch(`/api/app/${encodeURIComponent(ref)}/publish`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => ({}))) as {
        teardown?: { ok?: boolean; skipped?: boolean; error?: unknown };
        error?: unknown;
        message?: unknown;
      };
      if (!res.ok) {
        const message = toErrorString(data.error ?? data.message, "Unpublish failed");
        raiseLocalProblem({
          code: "UNPUBLISH_FAILED",
          owner: "publish",
          surface: "publish",
          title: "Unpublish failed",
          message,
          action: "retry-publish",
        });
        dispatchLifecycle({ type: "publish-state", publish: "failed" });
        return;
      }
      setBuiltAgent((prev) => (prev ? { ...prev, url: "" } : prev));
      const idle: PublishMenuState = { phase: "idle" };
      lastPublishedStateRef.current = null;
      lastDeployedUrlRef.current = null;
      setPublishState(idle);
      dispatchLifecycle({ type: "publish-state", publish: "idle" });
      setLogLines((prev) => [...prev, "[deploy] The app is offline."].slice(-400));
      if (data.teardown && data.teardown.ok === false) {
        raiseLocalProblem({
          code: "UNPUBLISH_TEARDOWN_UNCONFIRMED",
          owner: "publish",
          surface: "publish",
          title: "The app is offline, but cleanup did not finish",
          message: data.teardown.skipped
            ? "The public link is disabled, but server resources could not be cleaned up."
            : `The public link is disabled, but cleanup of server resources could not be confirmed: ${toErrorString(data.teardown.error, "unknown error")}`,
          action: "none",
        });
      }
    } catch (error) {
      raiseLocalProblem({
        code: "UNPUBLISH_NETWORK_ERROR",
        owner: "publish",
        surface: "publish",
        title: "Unpublish request interrupted",
        message: "No unpublish result arrived. Check the current publish status, then try again.",
        action: "retry-publish",
        technicalDetails: error instanceof Error ? error.message : undefined,
      });
      dispatchLifecycle({ type: "publish-state", publish: "failed" });
    } finally {
      setUnpublishing(false);
    }
  }
  return { publishAgent, cancelDeploy, unpublishAgent };
}
