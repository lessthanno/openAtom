import { type StudioUiLanguage } from "@/lib/studioActivityTimeline";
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
  const fallback = "Could not complete this action. Try again.";
  if (!content) return fallback;

  // The transport error is not a diagnostic surface. Provider names,
  // request IDs, routes, stacks, and command exit statuses remain in service
  // logs; the browser receives one short recovery-oriented message.
  if (INTERNAL_ERROR_DIAGNOSTIC_RE.test(content) || /^\s*(?:\{|\[)/.test(content) || content.includes("\n") || content.length > 220) return fallback;

  const problem = parseProblemFromContent(content);
  if (problem?.kind === "studio-error") {
    return `${problem.title}. ${problem.message}`;
  }
  return content;
}

export function safeFailedTerminalContent(content: string, problem: Extract<NonNullable<ChatMessage["problem"]>, { kind: "studio-error" }>): string {
  const value = content.trim();
  if (!value || value === problem.message || value === problem.technicalDetails) return "";

  // Failed turns may contain legacy provider/checkpoint diagnostics in their
  // compatibility text. The durable activity timeline and typed terminal
  // summary remain visible, while credentials, internal routes and raw
  // provider failures stay in structured service logs.
  if (INTERNAL_ERROR_DIAGNOSTIC_RE.test(value) || parseProblemFromContent(value)?.kind === "studio-error") return "";
  return value;
}

export function InlineErrorAlert({
  title,
  message,
  onRetry,
  retryLabel = "Retry",
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div role="alert" className="x-inline-error-alert grid w-full animate-[x-inline-alert-enter_220ms_var(--ease-out)_both] grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-[color-mix(in_srgb,var(--text-primary)_18%,transparent)] bg-[color-mix(in_srgb,var(--bg-surface)_94%,var(--brand))] px-3.5 py-[13px] text-[var(--text-primary)] shadow-[0_8px_24px_rgb(28_25_23_/_5%)] max-[560px]:grid-cols-[28px_minmax(0,1fr)]">
      <span className="x-inline-error-icon grid size-8 place-items-center rounded-full border border-[color-mix(in_srgb,var(--danger)_42%,transparent)] bg-[var(--bg-surface)] max-[560px]:size-7" aria-hidden="true">
        <span className="size-[7px] rounded-full bg-[var(--danger)] shadow-[0_0_0_4px_color-mix(in_srgb,var(--danger)_10%,transparent)]" />
      </span>
      <span className="x-inline-error-copy grid min-w-0 gap-0.5 text-[13px] leading-[1.45]">
        {title && <strong className="text-[13.5px] font-[650] tracking-[-0.015em]">{title}</strong>}
        <span className="text-[var(--text-secondary)]">{message}</span>
      </span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="x-inline-error-action inline-flex min-h-10 shrink-0 items-center justify-center rounded-full border border-[var(--text-primary)] bg-[var(--text-primary)] px-3.5 text-[13px] font-semibold text-[var(--bg-surface)] hover:-translate-y-px hover:border-[var(--brand)] hover:bg-[var(--brand)] hover:text-[#10120f] max-[560px]:col-start-2 max-[560px]:min-h-9 max-[560px]:w-fit">
          {retryLabel}
        </button>
      )}
    </div>
  );
}

export function compactStudioFailureReason(message: string, language: StudioUiLanguage = "en"): string {
  if (/^(?:The build environment stopped|构建环境在任务完成前)/.test(message)) return "The build environment stopped. Try again.";
  if (/^(?:The AI service connection ended|AI 服务连接在任务完成前)/.test(message)) return "The AI service connection ended. Try again.";
  if (/^(?:The execution connection timed out|执行连接在任务完成前)/.test(message)) return "The execution connection timed out or ended. Try again.";
  if (/^(?:This run ended before (?:Atoms|open[Aa]tom) received|本轮执行在收到详细失败原因前)/.test(message))
    return "This run ended before a detailed failure reason arrived.";
  // Keep a specific user-safe cause; omit the repeated saved-work reassurance.
  return message.trim().match(/^[\s\S]*?[。！？.!?](?=\s|$)/)?.[0] ?? message.trim();
}

export function TerminalProblemSummary({
  problem,
  onRetry,
  retrying = false,
  retried = false,
  language = "en",
}: {
  problem: Extract<NonNullable<ChatMessage["problem"]>, { kind: "studio-error" }>;
  onRetry?: () => void;
  retrying?: boolean;
  retried?: boolean;
  language?: StudioUiLanguage;
}) {
  const reason = compactStudioFailureReason(problem.message, language) || problem.title;
  const details = [problem.title, problem.message, problem.diagnosticId ? `Diagnostic ID ${problem.diagnosticId}` : ""].filter(Boolean).join("\n");
  return (
    <div className="x-studio-terminal-problem mt-2 grid min-h-12 grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[20px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-[var(--text-primary)]" {...(onRetry ? { role: "alert" } : {})}>
      <svg className="x-studio-terminal-problem-icon size-5" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.5" />
        <path d="M10 5.5v5M10 13.5v.1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
      <span className="x-studio-terminal-problem-copy min-w-0 whitespace-normal [overflow-wrap:anywhere] text-[13.5px] leading-[1.45]" title={details}>
        {reason}
      </span>
      {onRetry ? (
        <button type="button" className="x-studio-terminal-problem-action min-h-[34px] rounded-full border border-[var(--border-default)] px-2.5 text-[12.5px] font-semibold whitespace-nowrap" onClick={onRetry}>
          {"Retry"}
        </button>
      ) : retrying ? (
        <span className="x-studio-terminal-problem-action is-static inline-flex items-center text-[12.5px] text-[var(--text-tertiary)]">{"Retrying…"}</span>
      ) : retried ? (
        <span className="x-studio-terminal-problem-action is-static inline-flex items-center text-[12.5px] text-[var(--text-tertiary)]">{"Retried"}</span>
      ) : null}
    </div>
  );
}

export function isConversationProblemVisible(problem: ChatMessage["problem"] | undefined): boolean {
  if (!problem) return false;
  if (problem.surface && problem.surface !== "conversation") return false;
  if (!problem.state) return true;
  return problem.state === "active" || problem.state === "resolving";
}
