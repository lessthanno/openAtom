import { useState, useRef, useEffect, useCallback, useMemo, useReducer } from "react";
import { useRouter } from "next/navigation";
import { BASE_PATH } from "@/lib/apiUrl";
import type { StudioEditorTab } from "@/lib/studioUrl";
import { resolveStudioBackTarget } from "@/lib/studioBack";
import { localizeLegacyStudioChromeCopy } from "@/lib/studioLegacyChromeCopy";
import { STUDIO_CHAT_DEFAULT_WIDTH } from "@/lib/studioPaneResize";
import {
  createStudioLifecycleState,
  deriveStudioLifecycleView,
  reduceStudioLifecycle,
  studioProblemsFromHistory,
  type StudioProblem,
  type StudioProblemOwner,
  type StudioProblemSurface,
} from "@/lib/studioLifecycle";
import { settleStudioRetryHistory } from "@/lib/studioRecovery";
import { type WebStudioProps, type ChatMsg, type BuiltAgent } from "./session-data";
import { seedSessionHistoryRevision } from "./session-persistence";
import { createLocalStudioProblem, isRuntimeSessionId } from "./studio-runtime";
import { normalizeHistory } from "./session-history";

export function useSessionState(state: WebStudioProps & { initialTab: StudioEditorTab }) {
  const { initialSid, restoreFromSid, serverSnapshot } = state;
  const router = useRouter();
  const handleStudioBack = useCallback(() => {
    const target = resolveStudioBackTarget({
      historyIdx: typeof window === "undefined" ? undefined : (window.history.state as { idx?: number } | null)?.idx,
      historyLength: typeof window === "undefined" ? 1 : window.history.length,
      currentPathname: typeof window === "undefined" ? "" : window.location.pathname,
      referrer: typeof document === "undefined" ? undefined : document.referrer,
      origin: typeof window === "undefined" ? "" : window.location.origin,
      basePath: BASE_PATH,
    });
    if (target.kind === "history") {
      router.back();
      return;
    }
    router.push(target.href);
  }, [router]);
  const studioRootRef = useRef<HTMLDivElement>(null);
  const studioBodyRef = useRef<HTMLDivElement>(null);
  const chatWidthRef = useRef(STUDIO_CHAT_DEFAULT_WIDTH);
  const resizingChatRef = useRef(false);
  const dragStartXRef = useRef(0);
  const dragStartWidthRef = useRef(STUDIO_CHAT_DEFAULT_WIDTH);
  const [chatWidth, setChatWidth] = useState(STUDIO_CHAT_DEFAULT_WIDTH);
  const [chatMaxWidth, setChatMaxWidth] = useState(STUDIO_CHAT_DEFAULT_WIDTH);
  const [sid] = useState<string>(() => initialSid ?? "");
  const sidRef = useRef(initialSid ?? "");
  useEffect(() => {
    sidRef.current = sid;
  }, [sid]);
  useEffect(() => {
    if (!sid) return;
    seedSessionHistoryRevision(sid, serverSnapshot?.historyRevision);
  }, [serverSnapshot?.historyRevision, sid]);
  const bootstrapped = useRef(!initialSid);
  // Snapshotted at mount so useCallback deps don't re-fire send() on URL change.
  const restoreSidRef = useRef<string | null>(restoreFromSid ?? null);
  const reopenInFlightRef = useRef<number | null>(null);
  const previewRetryInFlightRef = useRef(false);
  const lastBuildTerminalRef = useRef<"completed" | "failed" | "cancelled" | null>(null);
  const previewOperationSeqRef = useRef(0);
  const verifiedPreviewRef = useRef(false);
  const turnHadVerifiedPreviewRef = useRef(new Map<string, boolean>());
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  useEffect(() => {
    loadingRef.current = loading;
  }, [loading]);
  const [lifecycle, dispatchLifecycle] = useReducer(reduceStudioLifecycle, undefined, createStudioLifecycleState);
  const lifecycleRef = useRef(lifecycle);
  useEffect(() => {
    lifecycleRef.current = lifecycle;
  }, [lifecycle]);
  const lifecycleView = useMemo(() => deriveStudioLifecycleView(lifecycle), [lifecycle]);
  const raiseStudioProblem = useCallback((problem: StudioProblem) => {
    dispatchLifecycle({ type: "problem-raised", problem });
  }, []);
  const raiseLocalProblem = useCallback(
    (input: Omit<Parameters<typeof createLocalStudioProblem>[0], "attemptId" | "turnId">) => {
      raiseStudioProblem(
        createLocalStudioProblem({
          ...input,
          attemptId: lifecycleRef.current.attempt.attemptId,
          turnId: lifecycleRef.current.attempt.turnId,
        })
      );
    },
    [raiseStudioProblem]
  );
  const clearStudioProblems = useCallback((surface?: StudioProblemSurface, owner?: StudioProblemOwner) => {
    dispatchLifecycle({ type: "problems-cleared", ...(surface ? { surface } : {}), ...(owner ? { owner } : {}) });
  }, []);
  const pageProblem = lifecycleView.pageProblem ?? lifecycleView.composerProblem;
  const retryableProblem =
    pageProblem?.action === "reload" || pageProblem?.action === "retry-turn"
      ? pageProblem
      : !pageProblem && lifecycleView.conversationProblem?.action === "retry-turn"
        ? lifecycleView.conversationProblem
        : undefined;
  const error = pageProblem?.message ? localizeLegacyStudioChromeCopy(pageProblem.message) : null;
  const clearPreviewRecoveryError = useCallback(() => {
    clearStudioProblems("preview");
  }, [clearStudioProblems]);
  const [history, setHistory] = useState<ChatMsg[]>(() => normalizeHistory(serverSnapshot?.history));
  const historyRef = useRef<ChatMsg[]>(history);
  const hydratedProblemSignatureRef = useRef("");
  const activeTurnIdRef = useRef<string | null>(null);
  const cancelledTurnIdsRef = useRef<Set<string>>(new Set());
  const activeTurnStartedAtRef = useRef<number | null>(null);
  const [activeTurnStartedAt, setActiveTurnStartedAt] = useState<number | null>(null);
  useEffect(() => {
    historyRef.current = history;
    for (const message of history) {
      if (message.role === "assistant" && message.turnStatus === "cancelled" && message.turnId) {
        cancelledTurnIdsRef.current.add(message.turnId);
      }
    }
  }, [history]);
  useEffect(() => {
    const problems = studioProblemsFromHistory(history);
    const signature = JSON.stringify(problems.map((problem) => [problem.id, problem.state, problem.action]));
    if (signature === hydratedProblemSignatureRef.current) return;
    hydratedProblemSignatureRef.current = signature;
    if (problems.length > 0) dispatchLifecycle({ type: "history-problems-synced", problems });
  }, [history]);
  const [builtAgent, setBuiltAgent] = useState<BuiltAgent | null>(() => serverSnapshot?.builtAgent ?? null);
  const builtAgentId = builtAgent?.id ?? null;
  const builtAgentRef = useRef<BuiltAgent | null>(serverSnapshot?.builtAgent ?? null);
  const hasRestorableSnapshotRef = useRef(serverSnapshot?.hasRestorableSnapshot === true);
  useEffect(() => {
    builtAgentRef.current = builtAgent;
  }, [builtAgent]);
  useEffect(() => {
    if (!builtAgentId) return;
    setHistory((prev) => {
      const settledHistory = settleStudioRetryHistory(prev);
      if (settledHistory.length === prev.length) return prev;
      historyRef.current = settledHistory;
      return settledHistory;
    });
  }, [builtAgentId]);
  const getSavedSnapshotRestoreRef = useCallback(() => {
    const built = builtAgentRef.current;
    if (hasRestorableSnapshotRef.current) return sidRef.current || null;
    if (!built?.id || isRuntimeSessionId(built.id)) return null;
    return sidRef.current || built.id;
  }, []);
  const [phase, setPhase] = useState("");
  const [previewRuntimePhase, setPreviewRuntimePhase] = useState<string>();
  // Default to an open conversation lane so restored builds still show the
  // chat context immediately. Users can collapse it with the AppBar toggle.
  const [chatOpen, setChatOpen] = useState(true);

  return {
    router,
    handleStudioBack,
    studioRootRef,
    studioBodyRef,
    chatWidthRef,
    resizingChatRef,
    dragStartXRef,
    dragStartWidthRef,
    chatWidth,
    setChatWidth,
    chatMaxWidth,
    setChatMaxWidth,
    sid,
    sidRef,
    bootstrapped,
    restoreSidRef,
    reopenInFlightRef,
    previewRetryInFlightRef,
    lastBuildTerminalRef,
    previewOperationSeqRef,
    verifiedPreviewRef,
    turnHadVerifiedPreviewRef,
    input,
    setInput,
    loading,
    setLoading,
    loadingRef,
    lifecycle,
    dispatchLifecycle,
    lifecycleRef,
    lifecycleView,
    raiseStudioProblem,
    raiseLocalProblem,
    clearStudioProblems,
    retryableProblem,
    error,
    clearPreviewRecoveryError,
    history,
    setHistory,
    historyRef,
    activeTurnIdRef,
    cancelledTurnIdsRef,
    activeTurnStartedAtRef,
    activeTurnStartedAt,
    setActiveTurnStartedAt,
    builtAgent,
    setBuiltAgent,
    builtAgentId,
    builtAgentRef,
    hasRestorableSnapshotRef,
    getSavedSnapshotRestoreRef,
    phase,
    setPhase,
    previewRuntimePhase,
    setPreviewRuntimePhase,
    chatOpen,
    setChatOpen,
  };
}
