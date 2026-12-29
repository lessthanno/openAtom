import { resolveVisibleStudioIdentity } from "@/lib/agentIdentity";
import { recordAcceptedStudioAnswer } from "@/lib/studioAnswer";
import { restoreStudioPendingInteraction } from "@/lib/studioSendState";
import type { StudioRuntimeState } from "@/lib/studioRuntimeState";
import type { ChatMessage } from "@/lib/types";

// Bridge a refresh between the /respond receipt and the session PUT. Never
// replay a POST, infer approval, or restore a receipt to a different request.
const receiptKey = (sid: string) => "atoms:studio:answer:" + sid;
export function rememberAnswer(sid: string, requestId: string, answers: Record<string, string>) {
  if (answers.__plan_action) return;
  try {
    sessionStorage.setItem(receiptKey(sid), JSON.stringify({ requestId, answers, expires: Date.now() + 30 * 60_000 }));
  } catch { /* Storage may be disabled. The remote save still runs. */ }
}

function acceptedAnswers(sid: string, requestId: string): Record<string, string> | null {
  try {
    const receipt = JSON.parse(sessionStorage.getItem(receiptKey(sid)) ?? "null");
    if (receipt?.requestId === requestId && receipt.expires > Date.now() && receipt.answers && !receipt.answers.__plan_action &&
        Object.values(receipt.answers).every(value => typeof value === "string")) return receipt.answers;
  } catch { /* Ignore unavailable or invalid tab state. */ }
  return null;
}

// Stop and turn_completed persist synchronously, before React commits the
// next runtime state. Clear the save ref as well as the visible prompt.
export function settlePendingInteraction(state: {
  pendingRequestRef: { current: string | null };
  runtimeStateRef: { current: StudioRuntimeState };
  setRuntimeState: (update: (previous: StudioRuntimeState) => StudioRuntimeState) => void;
}) {
  const requestId = state.pendingRequestRef.current ?? state.runtimeStateRef.current?.pendingQuestion?.requestId;
  if (!requestId) return;
  state.pendingRequestRef.current = null;
  const clear = (previous: StudioRuntimeState) =>
    previous.pendingQuestion?.requestId === requestId ? { ...previous, pendingQuestion: null } : previous;
  state.runtimeStateRef.current = clear(state.runtimeStateRef.current);
  state.setRuntimeState(clear);
}

// Older saves can contain both a terminal history entry and its unanswered
// prompt. Keep the transcript but never recreate a decision for that turn.
export function currentInteraction(history: ChatMessage[], runtime: StudioRuntimeState, activeId?: string | null) {
  const pending = runtime.pendingQuestion;
  if (!pending) return runtime;
  const start = history.map(m => m.role).lastIndexOf("user") + 1;
  const turnId = activeId || history.at(-1)?.turnId || history[start - 1]?.turnId;
  const settled = history.some((message, index) => {
    if (message.role !== "assistant") return false;
    if (message.planDraft?.requestId === pending.requestId) {
      if (index < start || message.planDraft.status === "approved" || message.turnStatus) return true;
      if (turnId && message.turnId && message.turnId !== turnId) return true;
    }
    if (index < start || !message.turnStatus) return false;
    if (turnId && message.turnId) return turnId === message.turnId;
    return index === history.length - 1 && !activeId;
  });
  return settled ? { ...runtime, pendingQuestion: null } : runtime;
}

export function recoverInteraction(sid: string, history: ChatMessage[], saved: StudioRuntimeState, activeId: string | null | undefined) {
  const runtime = currentInteraction(history, saved, activeId);
  const pending = runtime.pendingQuestion;
  if (!pending?.questions.length) return { history, runtime };
  // A pending question may have reached durable state before its speaker.
  // Never attach it to an earlier round by searching the whole conversation.
  const start = history.map(m => m.role).lastIndexOf("user") + 1;
  const current = history.slice(start);
  const turnId = activeId || history.at(-1)?.turnId || history[start - 1]?.turnId;
  const owner = current.reverse().find(m => m.role === "assistant" && m.agent?.key === pending.agentKey && (!turnId || m.turnId === turnId));
  if (!owner && pending.agentKey !== "lead") return { history, runtime };
  const message: ChatMessage = owner ?? {
    role: "assistant", content: "", ...(turnId ? { turnId } : {}),
    agent: resolveVisibleStudioIdentity({ key: "lead", name: "", role: "", initial: "", color: "" }),
  };
  const restored = restoreStudioPendingInteraction([message], pending);
  const receipt = pending.questions[0]?.id === "__plan__" ? null : acceptedAnswers(sid, pending.requestId);
  const next = receipt && !restored[0]?.answers ? recordAcceptedStudioAnswer(restored, pending.agentKey, pending.requestId, receipt) : restored;
  return {
    history: owner ? history.map(m => m === owner ? next[0]! : m) : [...history, ...next],
    // A saved prompt is still readable after its listening turn has exited.
    runtime: receipt || !activeId ? { ...runtime, pendingQuestion: null } : runtime,
  };
}

export function hasUnfinishedDiscussion(history: ChatMessage[]) {
  const last = history.at(-1);
  return last?.role === "assistant" && !last.turnStatus && Boolean(last.questions?.length || last.planDraft);
}

export function skipInitialPreviewCheck(input: {
  hasSource: boolean; cancelling: boolean; pending: boolean; loading: boolean; manual: boolean; restoring: boolean;
}) {
  return !input.hasSource && !input.cancelling && (input.pending || (!input.loading && !input.manual && !input.restoring));
}

// A Retry truncates ordinary history to the user prompt. Carry only the
// current lead's clarification pairs, never an old plan action or request ID.
export function planningRetry(history: ChatMessage[], prompt: string) {
  const lead = history.at(-1);
  const user = [...history].reverse().find(m => m.role === "user");
  if (!hasUnfinishedDiscussion(history) || lead?.agent?.key !== "lead" || lead.planDraft?.status === "approved" ||
      user?.content.trim() !== prompt.trim()) return;
  if (lead.skippedQuestions || lead.answers?.__skip_all === "true") return { skipped: true, pairs: [] };
  const pairs = (lead.questions ?? []).flatMap(({ id, q, type, options }) => {
    const answer = lead.answers?.[id];
    if (id.startsWith("__") || typeof answer !== "string" || !answer.trim()) return [];
    const choices = type === "choice" && options && options.length >= 2 && options.length <= 20 &&
      options.every(text => text.trim() && text.length <= 2000) ? options : undefined;
    return [{ question: q, answer, ...(choices ? { options: choices } : {}) }];
  });
  return { skipped: false, pairs: pairs.length === lead.questions?.length ? pairs : [] };
}
