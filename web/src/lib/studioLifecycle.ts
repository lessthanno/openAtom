import type { ChatMessage } from "@/lib/types";

export type StudioProblemOwner = "agent" | "transport" | "preview" | "composer" | "session" | "decision" | "publish" | "cancellation";

export type StudioProblemSurface = "conversation" | "preview" | "composer" | "page" | "publish";
export type StudioProblemState = "active" | "resolving" | "resolved" | "superseded";
export type StudioProblemAction = "retry-turn" | "retry-preview" | "reload" | "sign-in" | "retry-publish" | "none";

export interface StudioProblem {
  id: string;
  code: string;
  kind: "studio-error";
  owner: StudioProblemOwner;
  surface: StudioProblemSurface;
  state: StudioProblemState;
  action: StudioProblemAction;
  title: string;
  message: string;
  technicalDetails?: string;
  diagnosticId?: string;
  attemptId?: string;
  turnId?: string;
}

export interface StudioAttemptState {
  attemptId?: string;
  turnId?: string;
  retryOfTurnId?: string;
  request: "draft" | "posting" | "rejected" | "accepted";
  execution: "idle" | "queued" | "running" | "awaiting-user" | "cancelling" | "cancelled" | "completed" | "failed";
  stream: "idle" | "connecting" | "live" | "reconnecting" | "restoring" | "terminal";
  lastEventId?: number;
}

export type StudioPreviewDisposition =
  "preparing-runtime" | "waiting-first-source" | "starting" | "source-live" | "previous-live" | "stale" | "restore-failed" | "failed-no-source" | "unavailable";

export interface StudioLifecycleState {
  attempt: StudioAttemptState;
  preview: {
    runtime: "absent" | "provisioning" | "restoring" | "starting" | "ready" | "stale" | "failed";
    document: "empty" | "loading" | "ready" | "unavailable" | "failed";
    verification: "unknown" | "passed" | "incomplete" | "failed";
    disposition?: StudioPreviewDisposition;
    lastGoodUrl?: string;
  };
  publish: "idle" | "publishing" | "published" | "taking-offline" | "failed";
  problems: StudioProblem[];
}

export type StudioLifecycleEvent =
  | { type: "attempt-posting"; attemptId: string; retryOfTurnId?: string }
  | { type: "attempt-accepted"; attemptId: string; turnId?: string }
  | { type: "attempt-rejected"; attemptId: string }
  | { type: "attempt-execution"; execution: StudioAttemptState["execution"]; turnId?: string }
  | { type: "stream-live"; lastEventId?: number }
  | { type: "stream-reconnecting"; problem?: StudioProblem }
  | { type: "turn-cancelling"; turnId?: string }
  | { type: "runtime-turn-synced"; activeTurnId: string | null; cancellingTurnId: string | null }
  | { type: "turn-terminal"; turnId: string; status: "completed" | "failed" | "cancelled" }
  | { type: "preview-state"; preview: Partial<StudioLifecycleState["preview"]> }
  | { type: "publish-state"; publish: StudioLifecycleState["publish"] }
  | { type: "problem-raised"; problem: StudioProblem }
  | { type: "problem-resolving"; problemId: string }
  | { type: "problem-resolved"; problemId: string }
  | { type: "problem-superseded"; problemId: string }
  | { type: "history-problems-synced"; problems: StudioProblem[] }
  | { type: "problems-cleared"; surface?: StudioProblemSurface; owner?: StudioProblemOwner };

export function createStudioLifecycleState(): StudioLifecycleState {
  return {
    attempt: { request: "draft", execution: "idle", stream: "idle" },
    preview: { runtime: "absent", document: "empty", verification: "unknown", disposition: "preparing-runtime" },
    publish: "idle",
    problems: [],
  };
}

function replaceProblem(state: StudioLifecycleState, problemId: string, update: (problem: StudioProblem) => StudioProblem): StudioProblem[] {
  return state.problems.map((problem) => (problem.id === problemId ? update(problem) : problem));
}

function upsertProblem(problems: StudioProblem[], problem: StudioProblem): StudioProblem[] {
  const index = problems.findIndex((candidate) => candidate.id === problem.id);
  if (index < 0) return [...problems, problem];
  return problems.map((candidate, candidateIndex) => (candidateIndex === index ? problem : candidate));
}

export function reduceStudioLifecycle(state: StudioLifecycleState, event: StudioLifecycleEvent): StudioLifecycleState {
  switch (event.type) {
    case "attempt-posting":
      return {
        ...state,
        attempt: {
          attemptId: event.attemptId,
          retryOfTurnId: event.retryOfTurnId,
          request: "posting",
          execution: "queued",
          stream: "connecting",
        },
      };
    case "attempt-accepted":
      return {
        ...state,
        attempt: {
          ...state.attempt,
          attemptId: event.attemptId,
          turnId: event.turnId,
          request: "accepted",
          execution: "running",
          stream: "connecting",
        },
      };
    case "attempt-rejected":
      return event.attemptId !== state.attempt.attemptId
        ? state
        : { ...state, attempt: { ...state.attempt, request: "rejected", execution: "idle", stream: "terminal" } };
    case "attempt-execution":
      if (event.turnId && state.attempt.turnId && event.turnId !== state.attempt.turnId) return state;
      if (state.attempt.execution === "cancelled" && event.execution !== "cancelled") return state;
      return { ...state, attempt: { ...state.attempt, execution: event.execution, turnId: event.turnId ?? state.attempt.turnId } };
    case "stream-live":
      return {
        ...state,
        attempt: { ...state.attempt, stream: "live", lastEventId: event.lastEventId ?? state.attempt.lastEventId },
      };
    case "stream-reconnecting":
      return {
        ...state,
        attempt: { ...state.attempt, stream: "reconnecting" },
        problems: event.problem ? upsertProblem(state.problems, event.problem) : state.problems,
      };
    case "turn-cancelling":
      if (state.attempt.execution === "cancelled") return state;
      if (event.turnId && state.attempt.turnId && event.turnId !== state.attempt.turnId) return state;
      return { ...state, attempt: { ...state.attempt, execution: "cancelling" } };
    case "runtime-turn-synced": {
      // A new POST owns the composer. Stale /status from the previous turn
      // must not adopt that old identity while the next instruction is sending.
      if (state.attempt.request === "posting") return state;
      // Stop is local-authoritative. A delayed /status or stream_opened frame
      // must not revive the cancelled attempt as running, even with a different
      // activeTurnId. The next send goes through attempt-posting.
      if (state.attempt.execution === "cancelled") return state;
      const activeTurnId = event.activeTurnId?.trim() || undefined;
      const cancellingTurnId = event.cancellingTurnId?.trim() || undefined;
      if (!activeTurnId) {
        if (state.attempt.execution !== "cancelling") return state;
        return {
          ...state,
          attempt: { ...state.attempt, execution: "cancelled", stream: "terminal", request: "draft" },
        };
      }

      // Every terminal result is authoritative for its own turn. A delayed
      // status response must not resurrect it, while a genuinely newer turn is
      // adopted below with a fresh execution state.
      const terminalExecution = state.attempt.execution === "completed" || state.attempt.execution === "failed";
      if (terminalExecution && state.attempt.turnId === activeTurnId) return state;

      const isNewTurn = state.attempt.turnId !== activeTurnId;
      const execution = cancellingTurnId === activeTurnId ? "cancelling" : "running";
      return {
        ...state,
        attempt: {
          ...state.attempt,
          turnId: activeTurnId,
          request: "accepted",
          execution,
          stream: isNewTurn || state.attempt.stream === "terminal" ? "connecting" : state.attempt.stream,
        },
      };
    }
    case "turn-terminal": {
      if (event.status === "cancelled") {
        return {
          ...state,
          attempt: {
            ...state.attempt,
            turnId: event.turnId || state.attempt.turnId,
            request: "draft",
            execution: "cancelled",
            stream: "terminal",
          },
        };
      }
      if (state.attempt.turnId && event.turnId !== state.attempt.turnId) return state;
      if (state.attempt.execution === "cancelled") return state;
      return {
        ...state,
        attempt: { ...state.attempt, turnId: event.turnId, execution: event.status, stream: "terminal" },
      };
    }
    case "preview-state":
      return { ...state, preview: { ...state.preview, ...event.preview } };
    case "publish-state":
      return { ...state, publish: event.publish };
    case "problem-raised":
      return { ...state, problems: upsertProblem(state.problems, event.problem) };
    case "problem-resolving":
      return { ...state, problems: replaceProblem(state, event.problemId, (problem) => ({ ...problem, state: "resolving" })) };
    case "problem-resolved":
      return { ...state, problems: replaceProblem(state, event.problemId, (problem) => ({ ...problem, state: "resolved", action: "none" })) };
    case "problem-superseded":
      return { ...state, problems: replaceProblem(state, event.problemId, (problem) => ({ ...problem, state: "superseded", action: "none" })) };
    case "history-problems-synced":
      return { ...state, problems: event.problems.reduce(upsertProblem, state.problems) };
    case "problems-cleared":
      return {
        ...state,
        problems: state.problems.map((problem) => {
          if (problem.state !== "active" && problem.state !== "resolving") return problem;
          if (event.surface && problem.surface !== event.surface) return problem;
          if (event.owner && problem.owner !== event.owner) return problem;
          return { ...problem, state: "superseded" as const, action: "none" as const };
        }),
      };
  }
}

function latestVisibleProblem(state: StudioLifecycleState, surface: StudioProblemSurface): StudioProblem | undefined {
  return [...state.problems].reverse().find((problem) => problem.surface === surface && (problem.state === "active" || problem.state === "resolving"));
}

export function deriveStudioLifecycleView(state: StudioLifecycleState) {
  const execution = state.attempt.execution;
  return {
    turnStatus: execution,
    conversationProblem: latestVisibleProblem(state, "conversation"),
    previewProblem: latestVisibleProblem(state, "preview"),
    composerProblem: latestVisibleProblem(state, "composer"),
    pageProblem: latestVisibleProblem(state, "page"),
    publishProblem: latestVisibleProblem(state, "publish"),
    composerBusy:
      execution === "queued" || execution === "running" || execution === "awaiting-user" || execution === "cancelling" || state.attempt.request === "posting",
    previewDisposition: resolveStudioPreviewDisposition(state),
  };
}

export function resolveStudioPreviewDisposition(state: StudioLifecycleState): StudioPreviewDisposition {
  if (state.preview.disposition) return state.preview.disposition;
  if (latestVisibleProblem(state, "preview") && state.preview.lastGoodUrl) return "previous-live";
  if (latestVisibleProblem(state, "preview")) return "restore-failed";
  if (state.preview.runtime === "restoring") return "starting";
  if (state.preview.runtime === "provisioning") return "preparing-runtime";
  if (state.preview.verification === "passed" && state.preview.runtime === "ready") return "source-live";
  if (state.preview.runtime === "stale") return "stale";
  if (state.preview.runtime === "failed" && !state.preview.lastGoodUrl) return "failed-no-source";
  if (state.preview.document === "empty") return "waiting-first-source";
  return "unavailable";
}

interface ApiFailureInput {
  code?: string;
  message: string;
  attemptId?: string;
  turnId?: string;
}

export function studioProblemFromApiFailure(input: ApiFailureInput): StudioProblem {
  const code = input.code || "AGENT_REQUEST_FAILED";
  if (code.startsWith("PREVIEW_") || code.startsWith("SANDBOX_") || code === "SESSION_EXPIRED") {
    return {
      id: `preview:${code}:${input.attemptId || input.turnId || "runtime"}`,
      code,
      kind: "studio-error",
      owner: "preview",
      surface: "preview",
      state: "active",
      action: "retry-preview",
      title: "Preview unavailable",
      message: input.message,
      attemptId: input.attemptId,
      turnId: input.turnId,
    };
  }

  return {
    id: `agent:${code}:${input.attemptId || input.turnId || "request"}`,
    code,
    kind: "studio-error",
    owner: "agent",
    surface: "conversation",
    state: "active",
    action: code === "DAILY_LIMIT_REACHED" || code === "SITE_DAILY_LIMIT_REACHED" ? "none" : "retry-turn",
    title: "Request interrupted",
    message: input.message,
    attemptId: input.attemptId,
    turnId: input.turnId,
  };
}

export function studioProblemToChatProblem(problem: StudioProblem): NonNullable<ChatMessage["problem"]> {
  return {
    kind: "studio-error",
    id: problem.id,
    code: problem.code,
    owner: problem.owner,
    surface: problem.surface,
    state: problem.state,
    action:
      problem.action === "retry-turn" ||
      problem.action === "retry-preview" ||
      problem.action === "reload" ||
      problem.action === "sign-in" ||
      problem.action === "retry-publish"
        ? problem.action
        : "none",
    attemptId: problem.attemptId,
    turnId: problem.turnId,
    title: problem.title,
    message: problem.message,
    technicalDetails: problem.technicalDetails,
    ...(problem.diagnosticId ? { diagnosticId: problem.diagnosticId } : {}),
  };
}

export function retireStudioAttemptProblems(
  history: ChatMessage[],
  identity: { attemptId?: string; turnId?: string; reason: "retry-accepted" | "terminal" | "new-branch" }
): ChatMessage[] {
  return history.map((message) => {
    if (!message.problem) return message;
    const matchesAttempt = identity.attemptId && message.problem.attemptId === identity.attemptId;
    const matchesTurn = identity.turnId && (message.problem.turnId === identity.turnId || message.turnId === identity.turnId);
    if (!matchesAttempt && !matchesTurn) return message;
    return { ...message, problem: { ...message.problem, state: "superseded", action: "none" } as NonNullable<ChatMessage["problem"]> };
  });
}

function legacyProblem(message: ChatMessage, index: number): StudioProblem | undefined {
  const problem = message.problem;
  if (!problem || problem.id) return undefined;
  return {
    id: `legacy:agent:${message.turnId || index}`,
    code: "LEGACY_STUDIO_ERROR",
    kind: problem.kind,
    owner: "agent",
    surface: "conversation",
    state: "active",
    action: "retry-turn",
    attemptId: problem.attemptId,
    turnId: problem.turnId || message.turnId,
    title: problem.title,
    message: problem.message,
    technicalDetails: problem.technicalDetails,
  };
}

export function normalizeLegacyStudioProblems(history: ChatMessage[]): ChatMessage[] {
  return history.map((message, index) => {
    const legacy = legacyProblem(message, index);
    if (!legacy) return message;
    const laterInTurn = history.slice(index + 1).find((candidate) => candidate.role === "user" || candidate.turnStatus || candidate.activityEvents?.length);
    if (laterInTurn && laterInTurn.role !== "user") {
      legacy.state = "superseded";
    }
    return { ...message, problem: studioProblemToChatProblem(legacy) };
  });
}

/** Rehydrate the centralized problem axes from the durable transcript. The
 * transcript remains the persistence boundary; lifecycle state is a pure UI
 * projection and must not lose Top Up / Continue semantics after refresh. */
export function studioProblemsFromHistory(history: ChatMessage[]): StudioProblem[] {
  const problems: StudioProblem[] = [];
  history.forEach((message, index) => {
    const problem = message.problem;
    if (!problem) return;
    const id = problem.id || `history:${problem.kind}:${message.turnId || index}`;
    problems.push({
      id,
      code: problem.code || "STUDIO_REQUEST_FAILED",
      kind: "studio-error",
      owner: problem.owner || "agent",
      surface: problem.surface || "conversation",
      state: problem.state || "active",
      action: problem.action || "retry-turn",
      title: problem.title,
      message: problem.message,
      technicalDetails: problem.technicalDetails,
      ...(problem.diagnosticId ? { diagnosticId: problem.diagnosticId } : {}),
      attemptId: problem.attemptId,
      turnId: problem.turnId || message.turnId,
    });
  });
  return problems;
}
