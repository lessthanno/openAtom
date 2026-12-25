export type StudioFailureLanguage = "Chinese" | "English" | "zh" | "en";

const SOURCE_RECOVERY_FAILED = /source snapshot restore failed|no snapshot or valid owner-bound checkpoint|no durable source snapshot|failed to restore source/i;

const STUDIO_VERIFICATION_INCOMPLETE_RE =
  /typeScript check failed|verification|checkpoint|gate failed|verified renderable app|render verification|completion gate|deterministic|completion verification failed|database gate failed|failed to produce a verified renderable app|preview not ready|未通过交互与页面渲染验证|应用检查未通过/i;

const STUDIO_NO_SOURCE_CHANGE_RE = /no current-turn source changes|no workspace progress|did not apply the requested source change|没有应用用户要求的源码修改/i;

export function isStudioVerificationIssue(error: string): boolean {
  return !SOURCE_RECOVERY_FAILED.test(error) && STUDIO_VERIFICATION_INCOMPLETE_RE.test(error);
}

export function isStudioNoSourceChangeIssue(error: string): boolean {
  return STUDIO_NO_SOURCE_CHANGE_RE.test(error);
}

/** Completion-gate diagnostics finish the SSE turn. They are not transport interrupts. */
export function isStudioCompletionGateIssue(error: string): boolean {
  return isStudioVerificationIssue(error) || isStudioNoSourceChangeIssue(error);
}

export type StudioFailureCode =
  | "QUOTA_INSUFFICIENT"
  | "MODEL_PROVIDER_UNAVAILABLE"
  | "STUDIO_RUNTIME_INTERRUPTED"
  | "STUDIO_VERIFICATION_FAILED"
  | "STUDIO_NO_SOURCE_CHANGE"
  | "STUDIO_RUN_FAILED";

export type StudioTurnStage = "admission" | "runtime-prepare" | "source-restore" | "planning" | "implementation" | "verification" | "snapshot" | "finalization";

export function classifyStudioFailure(error: string | undefined): {
  code: StudioFailureCode;
  retryable: boolean;
  stage: StudioTurnStage;
} {
  const normalized = (error ?? "").trim();
  if (SOURCE_RECOVERY_FAILED.test(normalized)) return { code: "STUDIO_RUNTIME_INTERRUPTED", retryable: true, stage: "source-restore" };
  const upper = normalized.toUpperCase();
  if (upper === "STUDIO_SNAPSHOT_MISSING") return { code: "STUDIO_RUN_FAILED", retryable: true, stage: "snapshot" };
  if (/scaffold marker|expected text was not visible after interaction/i.test(normalized))
    return { code: "STUDIO_VERIFICATION_FAILED", retryable: true, stage: "verification" };
  if (upper === "QUOTA_INSUFFICIENT" || /insufficient_balance|余额不足/i.test(normalized)) {
    return { code: "QUOTA_INSUFFICIENT", retryable: false, stage: "admission" };
  }
  if (upper === "STUDIO_RUNTIME_INTERRUPTED" || /\b(?:e2b|sandbox)\b|runtime (?:closed|stopped|lost)|session (?:expired|not found)/i.test(normalized)) {
    return { code: "STUDIO_RUNTIME_INTERRUPTED", retryable: true, stage: "runtime-prepare" };
  }
  if (isStudioNoSourceChangeIssue(normalized)) {
    return { code: "STUDIO_NO_SOURCE_CHANGE", retryable: true, stage: "implementation" };
  }
  if (isStudioVerificationIssue(normalized)) {
    return { code: "STUDIO_VERIFICATION_FAILED", retryable: true, stage: "verification" };
  }
  if (upper === "MODEL_PROVIDER_UNAVAILABLE" || /model|provider|gateway|ai service|claude/i.test(normalized)) {
    return { code: "MODEL_PROVIDER_UNAVAILABLE", retryable: true, stage: "planning" };
  }
  return { code: "STUDIO_RUN_FAILED", retryable: true, stage: "implementation" };
}

/** Single public failure summary for service SSE terminals and web failure cards. */
export function buildStudioFailureSummary(error: string | undefined, _language: StudioFailureLanguage = "en"): string {
  const normalized = (error ?? "").trim();
  if (SOURCE_RECOVERY_FAILED.test(normalized)) return "Studio could not restore the saved app source, so editing never started. Retry from the conversation.";
  if (!normalized) {
    return "This run ended before openAtom received a detailed failure reason. Studio preserved the activity it received and any work that was saved. Try again from the latest available state.";
  }
  if (/^QUOTA_INSUFFICIENT$|out of credit/i.test(normalized)) {
    return "The model service is out of credit. Your saved work is preserved.";
  }
  if (/TypeScript check failed/i.test(normalized)) {
    const code = normalized.match(/error (TS\d{4,5}):/i)?.[1];
    const location = /backend\/src\//.test(normalized) ? "backend " : /frontend\/src\//.test(normalized) ? "frontend " : "";
    return `TypeScript check failed${code ? " (" + code + ")" : ""}. The preview can run even with type errors. Retry to fix the ${location}code and verify the app.`;
  }
  if (/Scaffold marker on <html>/i.test(normalized)) {
    return "Render verification failed because the starter marker remains in app/layout.tsx. Retry to repair the layout and verify the app before saving the app.";
  }
  if (/Starter scaffold marker remains/i.test(normalized)) {
    return "Render verification failed because the preview still shows the starter page. Retry to finish app/page.tsx and verify the app.";
  }
  if (/expected text was not visible after interaction/i.test(normalized)) {
    return "Browser verification failed because the expected text did not appear after the interaction. Retry to check the updated page.";
  }
  if (normalized === "STUDIO_SNAPSHOT_MISSING") return "The app source could not be saved. Retry the build to save the changes.";
  if (/no current-turn source changes|no workspace progress/i.test(normalized) || isStudioNoSourceChangeIssue(normalized)) {
    return "This run did not apply the requested source change, so it was not marked complete. Studio preserved the full activity history and previously saved work. Retry to continue the change.";
  }
  if (/MODEL_RUNTIME_INTERRUPTED|coding runtime .*?(?:ended|interrupted|stopped)/i.test(normalized)) {
    return "The coding runtime ended before it could apply this turn's change. Studio preserved the full activity history and previously saved work. Retry from the latest available state.";
  }
  if (isStudioVerificationIssue(normalized)) {
    return "The generated app did not pass interaction and render verification, so this run was not marked complete. Studio preserved the full activity history and any work that was saved. Retry to continue fixing the latest source.";
  }
  if (/\b(?:e2b|sandbox)\b|source snapshot|next\.js dev|runtime (?:closed|stopped|lost)|session (?:expired|not found)/i.test(normalized)) {
    return "The build environment stopped or could not be restored before the task finished. Studio preserved the activity it received and any work that was saved. Try again from the latest available state.";
  }
  if (/model|provider|gateway|ai service|claude/i.test(normalized)) {
    return "The AI service connection ended before the task finished. Studio preserved the activity it received and any work that was saved. Try again in a moment.";
  }
  if (/timeout|timed out|connection|socket|stream/i.test(normalized)) {
    return "The execution connection timed out or ended before the task finished. Studio preserved the activity it received and any work that was saved. Try again to continue.";
  }
  return "openAtom encountered an error before this run could finish. Studio preserved the activity it received and any work that was saved. Try again from the latest available state.";
}
