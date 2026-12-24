import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

/** Classify only public runtime codes/stages, never guesses from raw error text. */
export function isStudioPreviewRuntimeFailure(code?: string, stage?: string): boolean {
  return code === "STUDIO_RUNTIME_INTERRUPTED" || stage === "runtime-prepare" || stage === "source-restore";
}

export function studioFileActivityPhase(current: string, path: string, state: "pending" | "done"): string {
  if (isStudioRuntimeBootPhase(current)) return current;
  return state === "done" ? `Updated ${path}` : `Writing ${path}…`;
}

export const STUDIO_LIVE_INFRA_PHASE =
  /^(?:Connecting|Opening sandbox|Booting sandbox|Starting (?:Next\.js(?: preview| dev server)?|preview)|Loading preview|Restoring session|Installing dependencies|Reconnecting|Stopping build|Build stopped|正在连接|正在打开沙箱|正在启动预览|正在加载预览|正在恢复会话|正在安装依赖)/i;

export function isStudioRuntimeBootPhase(phase?: string): boolean {
  const text = (phase ?? "").replace(/\s*\(\d+s\)$/i, "").trim();
  if (!text) return false;
  return /^(?:Opening sandbox|Booting sandbox|Starting (?:Next\.js|preview)|Loading preview|Installing dependencies|Restoring session|Connecting|正在打开沙箱|正在启动预览|正在加载预览|正在安装依赖|正在连接|正在恢复会话)/i.test(
    text
  );
}

/**
 * `/status` (or restore) already proved the preview URL is live. Leftover
 * "Connecting to sandbox…" / "Opening sandbox…" copy must not keep
 * `runtimeBooting` true, or the Preview overlay never dismisses.
 */
export function resolvePhaseAfterVerifiedPreview(phase: string, cancellationPending = false): string {
  if (cancellationPending) return phase;
  return isStudioRuntimeBootPhase(phase) ? "" : phase;
}

export function studioLiveWaitCopy(kind: "thinking" | "working", _language: StudioUiLanguage): string {
  if (kind === "working") return "Working…";
  return "Thinking…";
}

export function localizeStudioPhase(phaseText: string, _language: StudioUiLanguage): string {
  const normalized = phaseText.replace(/\.\.\.$/, "…");
  const translations: Record<string, string> = {
    "Starting Next.js dev server…": "Starting preview…",
    "Starting Next.js dev server": "Starting preview…",
    "Starting preview…": "Starting preview…",
    "Starting preview": "Starting preview…",
    "Preview starting…": "Starting preview…",
    "正在连接…": "Connecting…",
    "正在连接沙箱…": "Connecting to sandbox…",
    "正在重新连接构建…": "Reconnecting to build…",
    "正在停止…": "Stopping build…",
    "已停止": "Build stopped.",
    "正在发布应用…": "Publishing your app…",
    "正在处理…": "Working…",
    "正在思考…": "Thinking…",
    "正在打开沙箱并恢复源码…": "Opening sandbox + restoring source…",
    "正在打开沙箱": "Opening sandbox",
    "正在启动沙箱…": "Booting sandbox…",
    "正在启动预览…": "Starting preview…",
    "正在加载预览…": "Loading preview…",
    "正在恢复会话…": "Restoring session…",
    "正在安装依赖…": "Installing dependencies…",
  };
  return translations[normalized] ?? phaseText;
}

export function parseStudioLivePhase(phase: string | undefined, language: StudioUiLanguage, hasActivity: boolean): { text: string; elapsedMs?: number } {
  const rawText = phase?.trim() || "Thinking…";
  const elapsedMatch = rawText.match(/^(.*?)\s*\((\d+)s\)$/i);
  const phaseText = elapsedMatch?.[1]?.trim() || rawText;
  const normalizedPhase = /^(?:Starting Next\.js|Starting preview|Preview starting)/i.test(phaseText) ? "Starting preview…" : phaseText;
  const text = STUDIO_LIVE_INFRA_PHASE.test(phaseText)
    ? localizeStudioPhase(normalizedPhase, language)
    : studioLiveWaitCopy(hasActivity ? "working" : "thinking", language);
  if (!elapsedMatch) return { text };
  return {
    text,
    elapsedMs: Number(elapsedMatch[2]) * 1000,
  };
}

export function studioPreviewLoadingCopy(
  phase: string | undefined,
  language: StudioUiLanguage,
  stage: "environment" | "files" | "preview" = "preview",
  runtimePhase?: string
): { title: string; detail: string } {
  // Only known service stage codes can override the compact fallback. Never
  // derive preview progress from narration, shell output, or model reasoning.
  const phases: Record<string, string> = {
    "checking-source": "Checking saved files…",
    "connecting-sandbox": "Connecting to sandbox…",
    "creating-sandbox": "Starting sandbox…",
    "writing-files": "Preparing project files…",
    "restoring-source": "Restoring files and dependencies…",
    restoring: "Restoring files and dependencies…",
    "installing-deps": "Installing dependencies…",
    "starting-preview": "Starting preview server…",
    "loading-preview": "Loading page…",
  };
  const copy = runtimePhase && Object.hasOwn(phases, runtimePhase) ? phases[runtimePhase] : undefined;
  if (copy) {
    return { title: copy, detail: copy };
  }
  const previewStarting = /^(?:Starting Next\.js|Starting preview|Preview starting|Loading preview|正在启动预览|正在加载预览)/i.test(phase ?? "");
  const runtimeStage = previewStarting ? "preview" : isStudioRuntimeBootPhase(phase) ? "environment" : stage;
  // Model/persona activity is not evidence of environment readiness. Keep
  // runtime copy independent from the conversation's Thinking fallback.
  const title = runtimeStage === "environment" ? "Preparing environment…" : runtimeStage === "files" ? "Waiting for the first page…" : "Loading preview…";
  return { title, detail: title };
}
