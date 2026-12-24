import type { ChatMessage } from "@/lib/types";
import { apiFetch } from "@/lib/apiUrl";
import type { StudioEditorTab } from "@/lib/studioUrl";
import { classifyStudioSessionLoad } from "@/lib/studioSessionLoad";
import { localizeLegacyStudioChromeCopy } from "@/lib/studioLegacyChromeCopy";
import { isLiveStudioRuntimeState } from "@/lib/studioRecovery";
import { isRuntimeSessionId } from "./studio-runtime";

/* ─── Types ─── */

export type ChatMsg = ChatMessage;

export type BuiltAgent = { id: string; slug: string; name: string; description: string; url: string };

/* ─── Main Props ─── */

export interface WebStudioProps {
  initialSid?: string;
  initialTab?: StudioEditorTab;
  initialPrompt?: string;
  /** Base route without the optional tab segment, e.g. `/studio/app/:id/editor`. */
  studioBasePath?: string;
  /** Set when /apps "Open editor" routes here for a previously-published
   *  web app. Triggers service-side sandbox restore from the latest
   *  AppSnapshot on the first /api/app/create call. */
  restoreFromSid?: string;
  /** SSR-provided BuildSession snapshot — chat history + builtAgent.
   *  Used as the authoritative initial state (overrides localStorage),
   *  so reopening on another device still shows the full conversation. */
  serverSnapshot?: {
    history: unknown;
    historyRevision?: number;
    builtAgent: BuiltAgent | null;
    hasRestorableSnapshot?: boolean;
    title?: string | null;
    runtimeSessionId?: string | null;
    runtimeState?: unknown;
    activeTurn?: boolean;
    activeTurnId?: string | null;
    activeTurnStartedAt?: number | null;
    cancelling?: boolean;
    cancellingTurnId?: string | null;
  } | null;
}

type WebStudioSnapshot = NonNullable<WebStudioProps["serverSnapshot"]>;

type RawWebStudioSession = {
  id?: string | null;
  buildType?: string | null;
  history?: unknown;
  historyRevision?: number | null;
  builtAgentId?: string | null;
  builtAgentSlug?: string | null;
  builtAgentName?: string | null;
  builtAgentDesc?: string | null;
  builtAgentUrl?: string | null;
  title?: string | null;
  hasRestorableSnapshot?: boolean;
  runtimeSessionId?: string | null;
  runtimeState?: unknown;
  runtimeSession?: {
    id?: string | null;
    state?: string | null;
    activeTurn?: boolean;
    activeTurnId?: string | null;
    activeTurnStartedAt?: number | null;
    cancelling?: boolean;
    cancellingTurnId?: string | null;
  } | null;
  agent?: {
    id?: string | null;
    slug?: string | null;
    name?: string | null;
    description?: string | null;
    deployedUrl?: string | null;
  } | null;
};

type WebStudioSessionLoad =
  | {
      kind: "ok";
      sessionId: string;
      buildType: "agent" | "app";
      snapshot: WebStudioSnapshot;
    }
  | { kind: "missing" }
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "error"; status: number; reason: "http" | "invalid-response" };

export type StudioSessionLoadFailure = {
  status: number;
  kind: "missing" | "error";
};

export function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function buildWebStudioSnapshot(session: RawWebStudioSession): WebStudioSnapshot {
  const sessionAgent = session.agent ?? null;
  const rawAgentId = stringValue(sessionAgent?.id) || stringValue(session.builtAgentId);
  const agentId = isRuntimeSessionId(rawAgentId) ? "" : rawAgentId;
  const builtAgent = agentId
    ? {
        id: agentId,
        slug: stringValue(sessionAgent?.slug) || stringValue(session.builtAgentSlug),
        name: stringValue(sessionAgent?.name) || stringValue(session.builtAgentName),
        description: localizeLegacyStudioChromeCopy(stringValue(sessionAgent?.description) || stringValue(session.builtAgentDesc)),
        url: stringValue(sessionAgent?.deployedUrl) || stringValue(session.builtAgentUrl),
      }
    : null;
  const runtimeState = stringValue(session.runtimeSession?.state);
  const persistedRuntimeSessionId = stringValue(session.runtimeSession?.id) || stringValue(session.runtimeSessionId);
  const liveRuntimeSessionId = persistedRuntimeSessionId && isLiveStudioRuntimeState(runtimeState) ? persistedRuntimeSessionId : null;
  const rawActiveTurnStartedAt = Number(session.runtimeSession?.activeTurnStartedAt);

  return {
    history: Array.isArray(session.history) ? session.history : [],
    historyRevision: Number.isInteger(session.historyRevision) && Number(session.historyRevision) >= 0 ? Number(session.historyRevision) : 0,
    builtAgent,
    title: stringValue(session.title),
    hasRestorableSnapshot: session.hasRestorableSnapshot === true,
    runtimeSessionId: liveRuntimeSessionId,
    runtimeState: session.runtimeState && typeof session.runtimeState === "object" ? session.runtimeState : null,
    activeTurn: session.runtimeSession?.activeTurn === true,
    activeTurnId: stringValue(session.runtimeSession?.activeTurnId) || null,
    activeTurnStartedAt: Number.isFinite(rawActiveTurnStartedAt) && rawActiveTurnStartedAt > 0 ? rawActiveTurnStartedAt : null,
    cancelling: session.runtimeSession?.cancelling === true,
    cancellingTurnId:
      stringValue(session.runtimeSession?.cancellingTurnId) ||
      (session.runtimeSession?.cancelling === true ? stringValue(session.runtimeSession?.activeTurnId) : "") ||
      null,
  };
}

export async function fetchWebStudioSession(sid: string, signal?: AbortSignal): Promise<WebStudioSessionLoad> {
  const res = await apiFetch(`/api/session/${encodeURIComponent(sid)}`, { signal });
  let payload: unknown = null;
  if (res.ok) {
    try {
      payload = await res.json();
    } catch {
      return { kind: "error", status: 502, reason: "invalid-response" };
    }
  }
  const disposition = classifyStudioSessionLoad(res.status, payload);
  if (disposition.kind !== "ok") return disposition;
  const session = disposition.session as RawWebStudioSession;
  return {
    kind: "ok",
    sessionId: stringValue(session.id) || sid,
    buildType: session.buildType === "app" ? "app" : "agent",
    snapshot: buildWebStudioSnapshot(session),
  };
}

export interface FileMeta {
  path: string;
  size: number;
}
export type SendOptions = {
  allowPendingDuplicate?: boolean;
  suppressUserMessage?: boolean;
  contextHistory?: ChatMsg[];
  retryOfTurnId?: string;
  retireProblemId?: string;
};
