import { useEffect } from "react";
import { apiFetch } from "@/lib/apiUrl";
import { openAuthenticatedEventStream, type AuthenticatedEventStream } from "@/lib/studioEventStream";
import type { useSessionState } from "./use-session-state";
import type { useWorkspaceState } from "./use-workspace-state";
import type { usePreviewState } from "./use-preview-state";
import type { useTurnState } from "./use-turn-state";
import type { useDeployFrames } from "./use-deploy-frames";
import { mapDeployPhaseToPublishState, type AppDeployFrame } from "./publish-state";
import { phaseToDisplayText } from "./studio-runtime";

export function useDeployStream(
  state: ReturnType<typeof useSessionState> &
    ReturnType<typeof useWorkspaceState> &
    ReturnType<typeof usePreviewState> &
    ReturnType<typeof useTurnState> &
    ReturnType<typeof useDeployFrames>
) {
  const { sid, setPhase, setPublishState, deployAbortRef, deployStreamLastIdRef, runtimeSid, setLogLines, applyDeployFrame } = state;

  useEffect(() => {
    const appRef = sid || runtimeSid;
    if (!appRef) return;
    if (deployAbortRef.current) return;
    let cancelled = false;
    let es: AuthenticatedEventStream | null = null;
    apiFetch(`/api/app/${encodeURIComponent(appRef)}/deploy-status`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          status: {
            state?: string;
            phase?: string | null;
            logs?: string[];
            url?: string | null;
            flyAppName?: string | null;
            error?: string | null;
            lastEventId?: number;
          } | null
        ) => {
          if (cancelled || !status) return;
          if (status.state === "error" || status.state === "cancelled") {
            // Terminal deploy failures are only actionable during the publish
            // attempt that produced them. Do not resurrect a stale quota/network
            // error every time the editor is opened.
            return;
          }
          if (status.logs?.length) {
            setLogLines((prev) => [...prev.filter((line) => !line.startsWith("[deploy]")), ...status.logs!.map((line) => `[deploy] ${line}`)].slice(-400));
          }
          if (status.state === "done" && status.url) {
            applyDeployFrame({
              deployed: { url: status.url, flyAppName: status.flyAppName ?? "" },
            });
            return;
          }
          if (status.state !== "running") return;
          setPublishState(status.phase ? (mapDeployPhaseToPublishState(status.phase) ?? { phase: "publishing" }) : { phase: "publishing" });
          setPhase(phaseToDisplayText(status.phase ?? "publishing"));
          const from = Math.max(deployStreamLastIdRef.current[appRef] ?? 0, status.lastEventId ?? 0);
          es = openAuthenticatedEventStream(`/api/app/${encodeURIComponent(appRef)}/deploy-stream?from=${from}`);
          es.onmessage = (msg) => {
            if (cancelled || !msg.data || msg.data === "[DONE]") return;
            if (msg.lastEventId) {
              const eventId = Number(msg.lastEventId);
              if (Number.isFinite(eventId)) deployStreamLastIdRef.current[appRef] = eventId;
            }
            try {
              applyDeployFrame(JSON.parse(msg.data) as AppDeployFrame);
            } catch {
              /* ignore malformed deploy frame */
            }
          };
          es.onerror = () => {
            es?.close();
          };
        }
      )
      .catch(() => {});
    return () => {
      cancelled = true;
      es?.close();
    };
  }, [sid, runtimeSid, applyDeployFrame]);
}
