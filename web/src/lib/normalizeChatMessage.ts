import type { ChatMessage } from "@/lib/types";
import { parseStudioProgressActivity, repairLegacyStudioNarration, sanitizeStudioActivityNarration } from "@/lib/studioActivityTimeline";
import { canonicalizeProductIdentity } from "@/lib/agentIdentity";
import { localizeLegacyStudioChromeCopy, localizeLegacyStudioProblemCopy } from "@/lib/studioLegacyChromeCopy";
import { isStudioCancelledStopCopy, studioCancelledStopCopyForDisplay } from "@/lib/studioConversationTurns";

type ChatMsg = ChatMessage;

function localizeFileAction(action: string): string {
  if (action === "编辑") return "Edited";
  if (action === "文件") return "File";
  return action;
}

/** Coerce persisted ChatMessage shape (may come from older schema / legacy
 *  snapshot) into the current ChatMsg structure. Drops rows whose role is
 *  neither "user" nor "assistant". */
export function normalizeChatMessage(message: unknown): ChatMsg | null {
  if (!message || typeof message !== "object") return null;
  const record = message as Record<string, unknown>;
  const role = record.role;
  if (role !== "user" && role !== "assistant") return null;
  const rawAgent = record.agent;
  const agent =
    rawAgent && typeof rawAgent === "object"
      ? canonicalizeProductIdentity({
          key: String((rawAgent as Record<string, unknown>).key ?? ""),
          name: String((rawAgent as Record<string, unknown>).name ?? ""),
          role: String((rawAgent as Record<string, unknown>).role ?? ""),
          initial: String((rawAgent as Record<string, unknown>).initial ?? ""),
          color: String((rawAgent as Record<string, unknown>).color ?? ""),
          mission: String((rawAgent as Record<string, unknown>).mission ?? ""),
        })
      : undefined;
  const toolCalls: ChatMsg["toolCalls"] = Array.isArray(record.toolCalls)
    ? record.toolCalls
        .map<NonNullable<NonNullable<ChatMsg["toolCalls"]>[number]> | null>((tool) => {
          if (!tool || typeof tool !== "object") return null;
          const t = tool as Record<string, unknown>;
          const name = typeof t.name === "string" ? t.name : "";
          const state = t.state;
          if (!name || (state !== "running" && state !== "done" && state !== "error")) {
            return null;
          }
          return {
            ...(typeof t.id === "string" && t.id ? { id: t.id } : {}),
            name,
            state,
            meta: t.meta && typeof t.meta === "object" ? (t.meta as Record<string, unknown>) : {},
          };
        })
        .filter((tool): tool is NonNullable<NonNullable<ChatMsg["toolCalls"]>[number]> => tool !== null)
    : undefined;
  const activityEvents: ChatMsg["activityEvents"] = Array.isArray(record.activityEvents)
    ? record.activityEvents
        .map<NonNullable<NonNullable<ChatMsg["activityEvents"]>[number]> | null>((event) => {
          if (!event || typeof event !== "object") return null;
          const item = event as Record<string, unknown>;
          if (typeof item.id !== "string" || !item.id) return null;
          if (item.kind === "text" && typeof item.content === "string" && (item.content.trim() || item.suppressUntilParagraph === true)) {
            const content = sanitizeStudioActivityNarration(repairLegacyStudioNarration(item.content));
            if (!content && item.suppressUntilParagraph !== true) return null;
            const through = item.throughEventId;
            return {
              id: item.id, kind: "text", content,
              ...(item.suppressUntilParagraph === true && { suppressUntilParagraph: true }),
              ...(item.pendingLineBreak === true && { pendingLineBreak: true }),
              ...(typeof through === "number" && Number.isSafeInteger(through) && through >= 0 ? { throughEventId: through } : {}),
            };
          }
          if (
            item.kind === "tool" &&
            typeof item.name === "string" &&
            item.name &&
            (item.state === "running" || item.state === "done" || item.state === "error")
          ) {
            return {
              id: item.id,
              kind: "tool",
              ...(typeof item.toolCallId === "string" && item.toolCallId ? { toolCallId: item.toolCallId } : {}),
              name: item.name,
              state: item.state,
              meta: item.meta && typeof item.meta === "object" ? (item.meta as Record<string, unknown>) : {},
            };
          }
          if (item.kind === "progress") return parseStudioProgressActivity(item);
          return null;
        })
        .filter((event): event is NonNullable<NonNullable<ChatMsg["activityEvents"]>[number]> => event !== null)
    : undefined;
  const questions: ChatMsg["questions"] = Array.isArray(record.questions)
    ? record.questions
        .map<NonNullable<NonNullable<ChatMsg["questions"]>[number]> | null>((question) => {
          if (!question || typeof question !== "object") return null;
          const q = question as Record<string, unknown>;
          const id = typeof q.id === "string" ? q.id : "";
          const text = typeof q.q === "string" ? q.q : "";
          const type = q.type;
          if (!id || !text || (type !== "choice" && type !== "text")) return null;
          return {
            id,
            q: text,
            type,
            ...(Array.isArray(q.options) ? { options: q.options.filter((opt): opt is string => typeof opt === "string") } : {}),
          };
        })
        .filter((question): question is NonNullable<NonNullable<ChatMsg["questions"]>[number]> => question !== null)
    : undefined;
  const answers =
    record.answers && typeof record.answers === "object"
      ? Object.fromEntries(Object.entries(record.answers as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : undefined;
  const planDraftRaw = record.planDraft && typeof record.planDraft === "object" ? (record.planDraft as Record<string, unknown>) : null;
  const planDraftStatus = planDraftRaw?.status === "approved" ? "approved" : planDraftRaw?.status === "awaiting_approval" ? "awaiting_approval" : null;
  const planDraft: ChatMsg["planDraft"] =
    planDraftRaw && typeof planDraftRaw.summary === "string" && planDraftRaw.summary.trim() && planDraftStatus
      ? {
          summary: planDraftRaw.summary.trim(),
          status: planDraftStatus,
          ...(typeof planDraftRaw.requestId === "string" && planDraftRaw.requestId ? { requestId: planDraftRaw.requestId } : {}),
        }
      : undefined;
  const skippedQuestions = record.skippedQuestions === true;
  const thinkingDurationMs =
    typeof record.thinkingDurationMs === "number" && Number.isFinite(record.thinkingDurationMs) ? record.thinkingDurationMs : undefined;
  const turnId = typeof record.turnId === "string" && record.turnId ? record.turnId : undefined;
  const turnStartedAt =
    typeof record.turnStartedAt === "number" && Number.isFinite(record.turnStartedAt) && record.turnStartedAt > 0 ? record.turnStartedAt : undefined;
  const contentFinalized = record.contentFinalized === true;
  const turnStatus =
    record.turnStatus === "completed" || record.turnStatus === "failed" || record.turnStatus === "cancelled" || record.turnStatus === "blocked"
      ? record.turnStatus
      : undefined;
  const files: ChatMsg["files"] = Array.isArray(record.files)
    ? record.files
        .map<NonNullable<NonNullable<ChatMsg["files"]>[number]> | null>((file) => {
          if (!file || typeof file !== "object") return null;
          const f = file as Record<string, unknown>;
          if (typeof f.path !== "string" || !f.path.trim()) return null;
          return {
            action: typeof f.action === "string" && f.action.trim() ? localizeFileAction(f.action) : "File",
            path: f.path,
            ...(typeof f.additions === "number" && Number.isFinite(f.additions) && f.additions >= 0 ? { additions: Math.floor(f.additions) } : {}),
            ...(typeof f.deletions === "number" && Number.isFinite(f.deletions) && f.deletions >= 0 ? { deletions: Math.floor(f.deletions) } : {}),
          };
        })
        .filter((file): file is NonNullable<NonNullable<ChatMsg["files"]>[number]> => file !== null)
    : undefined;
  const rawProblem = record.problem;
  const problem =
    rawProblem && typeof rawProblem === "object"
      ? (() => {
          const p = rawProblem as Record<string, unknown>;
          if (p.kind === "studio-error" && typeof p.title === "string" && typeof p.message === "string") {
            return localizeLegacyStudioProblemCopy({
              kind: p.kind,
              title: p.title,
              message: p.message,
              ...(typeof p.id === "string" ? { id: p.id } : {}),
              ...(typeof p.code === "string" ? { code: p.code } : {}),
              ...(p.owner === "agent" ||
              p.owner === "transport" ||
              p.owner === "preview" ||
              p.owner === "composer" ||
              p.owner === "session" ||
              p.owner === "decision" ||
              p.owner === "publish" ||
              p.owner === "cancellation"
                ? { owner: p.owner }
                : {}),
              ...(p.surface === "conversation" || p.surface === "preview" || p.surface === "composer" || p.surface === "page" || p.surface === "publish"
                ? { surface: p.surface }
                : {}),
              ...(p.state === "active" || p.state === "resolving" || p.state === "resolved" || p.state === "superseded" ? { state: p.state } : {}),
              ...(p.action === "retry-turn" ||
              p.action === "retry-preview" ||
              p.action === "reload" ||
              p.action === "sign-in" ||
              p.action === "retry-publish" ||
              p.action === "none"
                ? { action: p.action }
                : {}),
              ...(typeof p.attemptId === "string" ? { attemptId: p.attemptId } : {}),
              ...(typeof p.turnId === "string" ? { turnId: p.turnId } : {}),
              ...(typeof p.technicalDetails === "string" ? { technicalDetails: p.technicalDetails } : {}),
              ...(typeof p.diagnosticId === "string" ? { diagnosticId: p.diagnosticId } : {}),
            }) satisfies NonNullable<ChatMsg["problem"]>;
          }
          return undefined;
        })()
      : undefined;
  const repairedContent = typeof record.content === "string" ? repairLegacyStudioNarration(record.content) : "";
  const content =
    role === "assistant" && isStudioCancelledStopCopy(repairedContent)
      ? studioCancelledStopCopyForDisplay(repairedContent)
      : role === "assistant"
        ? localizeLegacyStudioChromeCopy(repairedContent)
        : repairedContent;
  return {
    role,
    content,
    ...(contentFinalized ? { contentFinalized: true } : {}),
    ...(turnStatus ? { turnStatus } : {}),
    ...(turnId ? { turnId } : {}),
    ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
    ...(files !== undefined ? { files } : {}),
    ...(problem ? { problem } : {}),
    ...(agent && agent.key ? { agent } : {}),
    ...(toolCalls && toolCalls.length ? { toolCalls } : {}),
    ...(activityEvents && activityEvents.length ? { activityEvents } : {}),
    ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
    ...(questions && questions.length ? { questions } : {}),
    ...(answers && Object.keys(answers).length ? { answers } : {}),
    ...(planDraft ? { planDraft } : {}),
    ...(skippedQuestions ? { skippedQuestions: true } : {}),
  };
}
