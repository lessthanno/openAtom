import { redactText } from "@/common/redaction/redactor";
import { type StudioResponseLanguage } from "@/lib/claude-sdk-runner";
import { buildStudioFailureSummary, classifyStudioFailure } from "@atoms-demo/harness";

export const PUBLIC_STUDIO_CONTROL_ERRORS = new Set(["QUOTA_INSUFFICIENT", "MODEL_PROVIDER_UNAVAILABLE", "STUDIO_RUNTIME_INTERRUPTED", "STUDIO_RUN_FAILED"]);

export const STUDIO_PUBLIC_SENSITIVE_KEY_RE =
  /(^|[_-])(authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|secret|password|cookie)([_-]|$)/i;

export const STUDIO_PUBLIC_ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");

export function sanitizeStudioPublicText(value: string, maxLength = 16_000): string {
  const printable = [...redactText(value).replace(STUDIO_PUBLIC_ANSI_RE, "")]
    .map((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127 ? " " : character;
    })
    .join("");
  return printable
    .replace(/\b(api[-_ ]?key|access[-_ ]?token|authorization|password|secret)\b\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    .slice(0, maxLength);
}

export function sanitizeStudioPublicValue(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return sanitizeStudioPublicText(value);
  if (depth >= 8) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => sanitizeStudioPublicValue(item, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        STUDIO_PUBLIC_SENSITIVE_KEY_RE.test(key) ? "[REDACTED]" : sanitizeStudioPublicValue(item, depth + 1),
      ])
    );
  }
  return sanitizeStudioPublicText(String(value));
}

export function studioPublicControlMessage(code: string, language: StudioResponseLanguage): string {
  if (code === "QUOTA_INSUFFICIENT") return language === "Chinese" ? "模型服务额度不足，已保存的内容仍然保留。" : "The model service is out of credit. Your saved work is preserved.";
  if (code === "MODEL_PROVIDER_UNAVAILABLE") return language === "Chinese" ? "AI 服务暂时不可用，请稍后重试。" : "AI service is temporarily unavailable. Please retry.";
  if (code === "STUDIO_RUNTIME_INTERRUPTED") return language === "Chinese" ? "任务完成前，编程环境已停止运行。请重试。" : "The coding runtime ended before the task finished. Please retry.";
  return buildStudioFailureSummary(undefined, language);
}

/** Remove provider, host, checkpoint, and credential diagnostics before a
 * Studio event crosses the public SSE/Redis boundary. Full errors stay in the
 * structured service log; the browser receives only a stable code and safe
 * summary. */

export function sanitizeStudioPublicEvent(data: Record<string, unknown>, language: StudioResponseLanguage): Record<string, unknown> {
  const next = sanitizeStudioPublicValue(data) as Record<string, unknown>;
  const rawError = typeof data.error === "string" ? data.error.trim() : "";
  if (rawError) {
    const normalizedCode = rawError.toUpperCase();
    const publicCode = PUBLIC_STUDIO_CONTROL_ERRORS.has(normalizedCode) ? normalizedCode : "STUDIO_RUN_FAILED";
    next.error = publicCode;
    next.message = studioPublicControlMessage(publicCode, language);
    if (typeof next.summary !== "string" || !next.summary.trim()) next.summary = buildStudioFailureSummary(rawError, language);
  }
  if (next.type === "error") {
    const requestedCode = typeof data.code === "string" ? data.code.trim().toUpperCase() : "";
    const publicCode = PUBLIC_STUDIO_CONTROL_ERRORS.has(requestedCode) ? requestedCode : "STUDIO_RUN_FAILED";
    return {
      ...next,
      code: publicCode,
      message:
        publicCode === "STUDIO_RUN_FAILED"
          ? buildStudioFailureSummary(typeof data.message === "string" ? data.message : undefined, language)
          : studioPublicControlMessage(publicCode, language),
    };
  }
  if (next.type === "agent_tool" && next.tool === "cli.error") {
    next.meta = {
      reason: "execution_failed",
      message: language === "Chinese" ? "此构建步骤未完成，诊断信息已保存在服务器日志中。" : "This build step did not complete. Diagnostic details were retained in server logs.",
    };
  }
  if (typeof data.toolError === "string" && data.toolError.trim()) {
    next.toolError = language === "Chinese" ? "构建命令未完成，诊断信息已保存在服务器日志中。" : "A build command did not complete. Diagnostic details were retained in server logs.";
  }
  if (next.type === "turn_completed" && next.terminalStatus === "failed") {
    const classified = classifyStudioFailure(typeof data.error === "string" ? data.error : typeof data.summary === "string" ? data.summary : undefined);
    next.code = typeof data.code === "string" && data.code.trim() ? data.code : classified.code;
    next.retryable = typeof data.retryable === "boolean" ? data.retryable : classified.retryable;
    next.stage = typeof data.stage === "string" && data.stage.trim() ? data.stage : classified.stage;
    if (typeof next.summary !== "string" || !next.summary.trim()) {
      next.summary = buildStudioFailureSummary(typeof data.error === "string" ? data.error : undefined, language);
    }
    if (!next.source || typeof next.source !== "object") next.source = { kind: "none", reason: "missing" };
    if (typeof next.preview !== "string" || !next.preview.trim()) next.preview = "unavailable";
    if (typeof next.lifecycleRevision !== "number" || !Number.isFinite(next.lifecycleRevision)) next.lifecycleRevision = 0;
    delete next.cause;
  }
  return next;
}

export function studioStopSummary(language: StudioResponseLanguage, readOnly = false): string {
  if (readOnly) {
    return language === "Chinese"
      ? "本轮只读检查已停止。完整执行记录均已保留。"
      : "This read-only check was stopped. The full activity history is preserved.";
  }
  return language === "Chinese"
    ? "本轮执行已停止。完整执行记录和已保存的工作均已保留。"
    : "This run was stopped. The full activity history and saved work are preserved.";
}
