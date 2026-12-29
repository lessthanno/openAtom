import { useId, useRef } from "react";
import { CircleAlert, RotateCcw, X } from "lucide-react";
import { type StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { localizeLegacyStudioChromeCopy, localizeLegacyStudioProblemCopy } from "@/lib/studioLegacyChromeCopy";
import type { ChatMessage } from "@/lib/types";
import { toRenderableText } from "./message-content";

const INTERNAL_ERROR_DIAGNOSTIC_RE =
  /(?:claude\s+(?:cli|sdk)|exit status|checkpoint\s+failed|request[_-]?id["']?\s*:|["']stack["']\s*:|\b(?:runner|worker)\.(?:ts|js):\d+|(?:postgres(?:ql)?|mysql|redis):\/\/|(?:model provider|gateway).{0,80}(?:error|failed|unavailable)|(?:error|failed|unavailable).{0,80}(?:model provider|gateway)|(?:get|post|put|patch|delete)\s+\/api\/\S+.{0,80}(?:failed|error|status|\b[45]\d\d\b)|(?:failed|error|status).{0,80}\/api\/)/i;

function parseProblemFromContent(content: string): ChatMessage["problem"] | undefined {
  if (/Claude SDK failed.*401|authentication_error|User not found/i.test(content)) {
    return {
      kind: "studio-error",
      title: "Build interrupted",
      message: "Saved work is preserved. Try again later.",
      technicalDetails: content,
    };
  }
  if (/Claude (?:CLI|SDK) failed.*(?:429|502|503|504)|UPSTREAM_PROVIDER_ERROR|MODEL_PROVIDER_UNAVAILABLE|GATEWAY_UNAVAILABLE/i.test(content)) {
    return {
      kind: "studio-error",
      title: "Build interrupted",
      message: "Saved work is preserved. Try again later.",
      technicalDetails: content,
    };
  }
  // Preview verification belongs to the right-side Preview surface. Keep its
  // narration in the durable Agent transcript, but never reinterpret it as a
  // left-side failure/retry card. The terminal Studio projection owns the
  // Agent turn outcome and preserves the full SSE timeline across refresh.
  if (INTERNAL_ERROR_DIAGNOSTIC_RE.test(content)) {
    return {
      kind: "studio-error",
      title: "Request interrupted",
      message: "This request did not finish. Try again.",
      technicalDetails: content,
    };
  }
  return undefined;
}

export function safeTopLevelStudioError(error: unknown, language: StudioUiLanguage): string {
  const content = toRenderableText(error).trim();
  const fallback = localizeLegacyStudioChromeCopy("Could not complete this action. Try again.", language);
  if (!content) return fallback;

  // The transport error is not a diagnostic surface. Provider names,
  // request IDs, routes, stacks, and command exit statuses remain in service
  // logs; the browser receives one short recovery-oriented message.
  if (INTERNAL_ERROR_DIAGNOSTIC_RE.test(content) || PRIVATE_DETAIL.test(content) || /^\s*(?:\{|\[)/.test(content) || content.includes("\n") || content.length > 220) return fallback;

  const problem = parseProblemFromContent(content);
  if (problem?.kind === "studio-error") {
    const { title, message } = localizeLegacyStudioProblemCopy(problem, language);
    return language === "zh" ? `${title}。${message}` : `${title}. ${message}`;
  }
  if (/^(?:Failed to fetch|NetworkError|Load failed|Network request failed)\.?$/i.test(content)) {
    return language === "zh" ? "连接失败，请检查网络后重试。" : "Connection failed. Check your network and try again.";
  }
  return localizedErrorCopy(content, language, fallback);
}

export function safeFailedTerminalContent(content: string, problem: Extract<NonNullable<ChatMessage["problem"]>, { kind: "studio-error" }>): string {
  const value = content.trim();
  if (!value || value === problem.message || value === problem.technicalDetails) return "";

  // Failed turns may contain legacy provider/checkpoint diagnostics in their
  // compatibility text. The durable activity timeline and typed terminal
  // summary remain visible, while credentials, internal routes and raw
  // provider failures stay in structured service logs.
  if (INTERNAL_ERROR_DIAGNOSTIC_RE.test(value) || PRIVATE_DETAIL.test(value) || parseProblemFromContent(value)?.kind === "studio-error") return "";
  return value;
}

export function InlineErrorAlert({
  title,
  message,
  onRetry,
  language = "en",
  retryLabel,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  language?: StudioUiLanguage;
  retryLabel?: string;
}) {
  const caption = title && localizedErrorCopy(title, language, language === "zh" ? "请求失败" : "Request failed");
  const detail = safeTopLevelStudioError(message, language);
  return (
    <div role="alert" className="x-inline-error-alert grid w-full animate-[x-inline-alert-enter_220ms_var(--ease-out)_both] grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-[color-mix(in_srgb,var(--text-primary)_18%,transparent)] bg-[color-mix(in_srgb,var(--bg-surface)_94%,var(--brand))] px-3.5 py-[13px] text-[var(--text-primary)] shadow-[0_8px_24px_rgb(28_25_23_/_5%)] max-[560px]:grid-cols-[28px_minmax(0,1fr)]">
      <span className="x-inline-error-icon grid size-8 place-items-center rounded-full border border-[color-mix(in_srgb,var(--danger)_42%,transparent)] bg-[var(--bg-surface)] max-[560px]:size-7" aria-hidden="true">
        <span className="size-[7px] rounded-full bg-[var(--danger)] shadow-[0_0_0_4px_color-mix(in_srgb,var(--danger)_10%,transparent)]" />
      </span>
      <span className="x-inline-error-copy grid min-w-0 gap-0.5 text-[13px] leading-[1.45]">
        {caption && <strong className="text-[13.5px] font-[650] tracking-[-0.015em]">{caption}</strong>}
        <span className="text-[var(--text-secondary)]">{detail}</span>
      </span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="x-inline-error-action inline-flex min-h-10 shrink-0 items-center justify-center rounded-full border border-[var(--text-primary)] bg-[var(--text-primary)] px-3.5 text-[13px] font-semibold text-[var(--bg-surface)] hover:-translate-y-px hover:border-[var(--brand)] hover:bg-[var(--brand)] hover:text-[#10120f] max-[560px]:col-start-2 max-[560px]:min-h-9 max-[560px]:w-fit">
          {retryLabel ?? (language === "zh" ? "重试" : "Retry")}
        </button>
      )}
    </div>
  );
}

export function compactStudioFailureReason(message: string, language: StudioUiLanguage = "en"): string {
  const short = (text: string) => localizeLegacyStudioChromeCopy(text, language);
  if (/^(?:The build environment stopped|构建环境在任务完成前|任务完成前，构建环境)/.test(message)) return short("The build environment stopped. Try again.");
  if (/^(?:The AI service connection ended|AI 服务连接在任务完成前|任务完成前，与 AI 服务)/.test(message)) return short("The AI service connection ended. Try again.");
  if (/^(?:The execution connection timed out|执行连接在任务完成前|任务完成前，连接)/.test(message)) return short("The execution connection timed out or ended. Try again.");
  if (/^(?:This run ended before (?:Atoms|open[Aa]tom) received|本轮执行在收到详细失败原因前|本次任务提前结束)/.test(message))
    return short("This run ended before a detailed failure reason arrived.");
  // Keep a specific user-safe cause; omit the repeated saved-work reassurance.
  const value = short(message.trim());
  return value.match(/^[\s\S]*?(?:[。！？]|[.!?](?=\s|$))/)?.[0] ?? value;
}

const PRIVATE_DETAIL = /(?:https?:\/\/|\b(?:bearer|authorization|cookie|password|token|api[_-]?key|secret)\b|\bsk-[\w-]+|\b[\w.+-]+@[\w.-]+\.\w+|\/Users\/|\/home\/|\bat .+\(.+:\d+:\d+\)|^\s*[{[])/i;

function publicReason(message: string) {
  const value = message.trim();
  if (!value || INTERNAL_ERROR_DIAGNOSTIC_RE.test(value) || PRIVATE_DETAIL.test(value) || parseProblemFromContent(value))
    return "";
  return value;
}

// Older sessions and network failures may contain a system error in the other
// language. Only localize error copy here, never model replies or tool output.
function localizedErrorCopy(text: string, language: StudioUiLanguage, fallback: string) {
  const copy = localizeLegacyStudioChromeCopy(publicReason(text), language);
  if (!copy || /\p{Script=Han}/u.test(copy) !== (language === "zh")) return fallback;
  return copy;
}

function failureLabel(message: string, title: string, language: StudioUiLanguage) {
  const zh = language === "zh";
  if (/^(?:前端 |后端 )?TypeScript (?:check failed|检查未通过)/i.test(message)) return zh ? "TypeScript 检查未通过" : "TypeScript check failed";
  if (/^(?:Browser (?:verification|check) failed|浏览器验证未通过)/i.test(message)) return zh ? "浏览器验证未通过" : "Browser check failed";
  if (/^(?:Render verification failed|渲染验证未通过)/i.test(message)) return zh ? "渲染验证未通过" : "Render check failed";
  if (/^(?:The execution connection timed out|执行连接在任务完成前|任务完成前，连接)/i.test(message)) return zh ? "连接中断" : "Connection interrupted";
  if (/^(?:The build environment stopped|构建环境在任务完成前|任务完成前，构建环境)/i.test(message)) return zh ? "构建环境已停止" : "Environment stopped";
  if (/^(?:The AI service connection ended|AI 服务连接在任务完成前|任务完成前，与 AI 服务)/i.test(message)) return zh ? "AI 服务连接中断" : "AI connection ended";
  if (/^(?:The generated app did not pass interaction|生成的应用未通过交互)/i.test(message)) return zh ? "应用检查未通过" : "App check failed";
  const fallback = zh ? "构建中断" : "Build interrupted";
  return title.length <= 40 ? localizedErrorCopy(title, language, fallback) : fallback;
}

export function TerminalProblemSummary({
  problem,
  onRetry,
  language = "en",
}: {
  problem: NonNullable<ChatMessage["problem"]>;
  onRetry?: () => void;
  language?: StudioUiLanguage;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  if (!isConversationProblemVisible(problem)) return null;
  const zh = language === "zh";
  const safe = publicReason(problem.message);
  const label = failureLabel(safe, problem.title, language);
  const reason = localizedErrorCopy(safe, language, zh ? "本轮未能完成，请重试。" : "This run could not finish. Try again.");
  const diagnosticId = problem.diagnosticId && /^[a-zA-Z0-9_-]{1,64}$/.test(problem.diagnosticId) ? problem.diagnosticId : null;
  const canRetry = onRetry && (!problem.action || problem.action === "retry-turn") && problem.state !== "resolving";
  return (
    <div className="x-studio-terminal-problem mt-1 flex min-h-[30px] flex-wrap items-center gap-x-2 text-[13px] leading-5">
      <span role="alert" className="flex min-w-0 items-center gap-1.5 text-[var(--danger)] [overflow-wrap:anywhere]">
        <CircleAlert size={15} aria-hidden className="shrink-0" />
        {label}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <button type="button" aria-haspopup="dialog" className="min-h-[30px] text-[var(--text-secondary)] hover:underline pointer-coarse:min-h-11"
          onClick={() => dialog.current?.showModal()}>
          {zh ? "详情" : "Details"}
        </button>
        {canRetry && (
          <button type="button" className="inline-flex min-h-[30px] items-center gap-1 font-medium hover:underline pointer-coarse:min-h-11" onClick={onRetry}>
            <RotateCcw size={13} aria-hidden />
            {zh ? "重试" : "Retry"}
          </button>
        )}
      </div>
      <dialog ref={dialog} aria-labelledby={titleId}
        className="m-auto w-80 max-w-[calc(100%-2rem)] rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-[var(--text-primary)] shadow-lg backdrop:bg-black/15">
        <div className="flex items-center justify-between gap-2">
          <strong id={titleId}>{label}</strong>
          <button type="button" aria-label={zh ? "关闭详情" : "Close details"} className="grid size-8 place-items-center pointer-coarse:size-11" onClick={() => dialog.current?.close()}>
            <X size={16} aria-hidden />
          </button>
        </div>
        <p className="mt-1 whitespace-pre-wrap text-[var(--text-secondary)] [overflow-wrap:anywhere]">{reason}</p>
        {diagnosticId && <p className="mt-2 text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere]">{zh ? "诊断编号" : "Diagnostic ID"} {diagnosticId}</p>}
      </dialog>
    </div>
  );
}

export function isConversationProblemVisible(problem: ChatMessage["problem"] | undefined): boolean {
  if (!problem) return false;
  if (problem.owner === "preview" || (problem.surface && problem.surface !== "conversation")) return false;
  if (!problem.state) return true;
  return problem.state === "active" || problem.state === "resolving";
}
