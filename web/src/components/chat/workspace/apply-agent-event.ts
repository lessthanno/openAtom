import { flushSync } from "react-dom";
import type { WebBuildEvent } from "@atoms-demo/harness";
import { shouldAppendStudioAgentTurnMessage, shouldRenderStudioAgentActivity } from "@/lib/studioSendState";
import { sanitizeStudioActivityNarration } from "@/lib/studioActivityTimeline";
import { projectStudioTextChunk } from "@/lib/studioTurnProjection";
import { isStudioRuntimeBootPhase } from "@/lib/studioLivePhase";
import { canonicalizeProductIdentity } from "@/lib/agentIdentity";
import { type BuildEventState } from "./use-build-events";
import { type ApplyWebBuildEventOptions, normalizeSkillMd } from "./studio-runtime";
import { type ChatMsg } from "./session-data";
import { sanitizeAgentSpeakChunk } from "./session-history";

export function applyAgentEvent(
  state: BuildEventState,
  j: WebBuildEvent,
  options: ApplyWebBuildEventOptions,
  eventTurnId: string | undefined,
  eventTurnStartedAt: number | undefined,
  isReplay: boolean
) {
  const {
    setHistory,
    setBuiltAgent,
    setPhase,
    setActiveTab,
    setSkillMd,
    engSkillBufRef,
    runtimeSidRef,
    setRuntimeState,
    iframeUrlRef,
    setPreviewUrlPendingLoad,
    appNameRef,
    keepWorkspaceTabsReady,
    ensureBuiltAgentForUrl,
    activityEventSeqRef,
    pendingCompletionSummariesRef,
    finalMetaRef,
    setSystemNotice,
    patchAgentMsg,
    upsertToolCall,
  } = state;
  if (j.type === "agent_enter" && j.agent) {
    setSystemNotice("");
    const agent = canonicalizeProductIdentity(j.agent as NonNullable<ChatMsg["agent"]>);
    setRuntimeState((prev) => ({
      ...prev,
      queryMode: agent.key === "impl" ? "loop" : "query",
      activePersona: {
        key: agent.key,
        name: agent.name,
        role: agent.role,
        initial: agent.initial,
        color: agent.color,
        ...(j.mission ? { mission: j.mission } : {}),
      },
      pendingQuestion: prev.pendingQuestion?.agentKey === agent.key ? null : prev.pendingQuestion,
    }));
    setHistory((msgs) => {
      if (!shouldAppendStudioAgentTurnMessage(msgs, agent.key, eventTurnId, isReplay)) return msgs;
      return [
        ...msgs,
        {
          role: "assistant",
          content: "",
          ...(eventTurnId ? { turnId: eventTurnId } : {}),
          ...(eventTurnStartedAt !== undefined ? { turnStartedAt: eventTurnStartedAt } : {}),
          agent: {
            key: agent.key,
            name: agent.name,
            role: agent.role,
            initial: agent.initial,
            color: agent.color,
            mission: j.mission,
          },
        },
      ];
    });
    // Visible speakers are the team leader and the engineer. Internal
    // planner/designer hand-offs stay out of the transcript.
    // Runtime boot copy is owned by sandbox/preview until Next is actually serving.
    setPhase((current) => (isStudioRuntimeBootPhase(current) ? current : agent.key === "impl" ? "Working…" : "Thinking…"));
    if (agent.key === "impl") {
      const url = options.previewUrlRef.current || iframeUrlRef.current;
      const finalName = finalMetaRef.current.name?.trim() || appNameRef.current;
      const finalDescription = finalMetaRef.current.description?.trim() || "Generated app";
      const sessionId = runtimeSidRef.current ?? "local";
      if (url && /^https?:\/\//.test(url)) {
        ensureBuiltAgentForUrl(url, {
          id: sessionId,
          name: finalName,
          description: finalDescription,
        });
      } else {
        setBuiltAgent((prev) =>
          prev
            ? { ...prev, name: finalName, description: finalDescription }
            : {
                id: sessionId,
                slug: "local",
                name: finalName,
                description: finalDescription,
                url: "",
              }
        );
      }
      setActiveTab("preview");
    }
  }
  if (j.type === "agent_done" && j.agentKey === "impl") {
    keepWorkspaceTabsReady();
    const url = options.previewUrlRef.current || iframeUrlRef.current;
    if (url && /^https?:\/\//.test(url) && iframeUrlRef.current !== url) {
      setPreviewUrlPendingLoad(url);
    }
  }
  if (j.type === "agent_done" && j.agentKey) {
    const doneSummary = typeof (j as { summary?: unknown }).summary === "string" ? ((j as { summary?: string }).summary ?? "").trim() : "";
    if (j.agentKey === "impl" && eventTurnId && doneSummary) {
      pendingCompletionSummariesRef.current.set(eventTurnId, doneSummary);
    }
    setRuntimeState((prev) => ({
      ...prev,
      activePersona: prev.activePersona?.key === j.agentKey ? null : prev.activePersona,
      pendingQuestion: prev.pendingQuestion?.agentKey === j.agentKey ? null : prev.pendingQuestion,
    }));
    patchAgentMsg(
      j.agentKey,
      (m) => {
        const settledActivity = (m.activityEvents ?? []).map((event) =>
          event.kind === "tool" && event.state === "running" ? { ...event, state: "done" as const } : event
        );
        // `agent_done` closes one internal persona, not the user task.
        // Keep the ordered activity intact; only `turn_completed` may
        // extract and publish the durable final answer.
        return {
          ...m,
          activityEvents: settledActivity,
          toolCalls: (m.toolCalls ?? []).map((tool) =>
            tool.state === "running"
              ? {
                  ...tool,
                  state: "done" as const,
                }
              : tool
          ),
        };
      },
      eventTurnId
    );
  }
  if (j.type === "agent_tool" && shouldRenderStudioAgentActivity(j.agentKey) && j.meta?.text) {
    setPhase(j.meta.text);
  }
  if (j.type === "agent_tool" && shouldRenderStudioAgentActivity(j.agentKey) && j.tool && j.state) {
    if (typeof j.meta?.toolUseId === "string" && j.meta.toolUseId) {
      // Same rationale as the tool_use branch above: flushSync when the
      // tool enters "running" so React commits it before the paired
      // agent_tool "done" event can batch in and hide it. "done" / "error"
      // events stay in the normal batched path — no extra cost.
      const commit = () =>
        upsertToolCall(
          j.agentKey!,
          {
            id: j.meta!.toolUseId as string,
            name: j.tool!,
            state: j.state!,
            meta: {
              ...(j.meta?.text ? { text: j.meta.text } : {}),
              ...(j.meta?.summary ? { summary: j.meta.summary } : {}),
            },
          },
          undefined,
          eventTurnId
        );
      if (j.state === "running") {
        flushSync(commit);
      } else {
        commit();
      }
    }
  }
  if (j.type === "agent_speak" && typeof j.content === "string" && j.agentKey) {
    const agentKey = j.agentKey;
    if (agentKey === "eng") {
      engSkillBufRef.current += j.content;
      const normalized = normalizeSkillMd(engSkillBufRef.current);
      if (normalized) setSkillMd(normalized);
    } else if (shouldRenderStudioAgentActivity(agentKey)) {
      const chunk = sanitizeStudioActivityNarration(sanitizeAgentSpeakChunk(j.content));
      if (chunk) {
        const activityId =
          options.eventId !== null && options.eventId !== undefined ? `text:event-${options.eventId}` : `text:local-${++activityEventSeqRef.current}`;
        patchAgentMsg(agentKey, (message) => projectStudioTextChunk(message, { activityId, content: chunk, isReplay }), eventTurnId);
      }
    }
  }
}
