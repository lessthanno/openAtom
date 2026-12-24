import type { WebBuildEvent } from "@atoms-demo/harness";
import type { ChatMessage } from "@/lib/types";
import { PRODUCT_NAME } from "@/lib/agentIdentity";
import { type StudioProblem, type StudioProblemOwner, type StudioProblemSurface } from "@/lib/studioLifecycle";
import { stringValue } from "./session-data";

export const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export const SNAPSHOT_RESTORE_MISSING_RE = /Source snapshot restore failed:\s*no snapshot for ref\.\s*Refusing to continue from a blank template\./i;

export const SNAPSHOT_RESTORE_UNAVAILABLE_MESSAGE =
  "This build finished without a saved source snapshot, so Preview cannot be restored. Send the request again.";

export const SANDBOX_RECONNECT_FAILED_MESSAGE = "Preview is unreachable. Your conversation is still here. Retry the connection.";

export const PREVIEW_HEALTH_CHECK_FAILED_MESSAGE = "Preview did not pass the availability check. Try again.";

export const UI_LANGUAGE = "en" as const;

const RUNTIME_SESSION_ID_RE = /^s_[0-9a-f]{16}$/i;

export function isMobileStudioViewport(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches;
}

export function createLocalStudioProblem(input: {
  code: string;
  owner: StudioProblemOwner;
  surface: StudioProblemSurface;
  title: string;
  message: string;
  action?: StudioProblem["action"];
  attemptId?: string;
  turnId?: string;
  technicalDetails?: string;
  diagnosticId?: string;
}): StudioProblem {
  const identity = input.attemptId || input.turnId || "current";
  return {
    id: `${input.owner}:${input.code}:${identity}`,
    code: input.code,
    kind: "studio-error",
    owner: input.owner,
    surface: input.surface,
    state: "active",
    action: input.action ?? "none",
    title: input.title,
    message: input.message,
    ...(input.attemptId ? { attemptId: input.attemptId } : {}),
    ...(input.turnId ? { turnId: input.turnId } : {}),
    ...(input.technicalDetails ? { technicalDetails: input.technicalDetails } : {}),
    ...(input.diagnosticId ? { diagnosticId: input.diagnosticId } : {}),
  };
}

export type RuntimeStreamState = "connecting" | "active" | "terminal" | "restoring" | "stopped";

type RuntimeTerminalCode = "SESSION_EXPIRED" | "STALE_RUNTIME" | "RUNTIME_CLOSED" | "OWNER_LOST";

export type RuntimeTerminalEvent = WebBuildEvent & {
  terminal?: boolean;
  code?: RuntimeTerminalCode;
  restorable?: boolean;
  message?: string;
  error?: unknown;
};

export type RuntimeStreamOpenedEvent = {
  type?: unknown;
  currentSeq?: unknown;
  activeTurnId?: unknown;
  activeTurnStartedAt?: unknown;
};

export type ApplyWebBuildEventOptions = {
  previewUrlRef: { current: string | null };
  isReplay?: boolean;
  eventId?: number | null;
};

export type AppRuntimeStatus = {
  sessionId?: string;
  sandboxId?: string;
  previewUrl?: string | null;
  deployedUrl?: string | null;
  flyAppName?: string | null;
  activeTurn?: boolean;
  activeTurnId?: string | null;
  activeTurnStartedAt?: number | null;
  cancelling?: boolean;
  cancellingTurnId?: string | null;
  state?: "active" | "starting-preview" | "deploying" | "stale" | "expired" | string;
  error?: string;
};

type InvalidPreviewRuntimeAction = "continue" | "recover" | "settle-cancelled";

export function resolveInvalidPreviewRuntimeAction(input: {
  responseOk: boolean;
  state: AppRuntimeStatus["state"];
  cancellationPending: boolean;
  liveBuild?: boolean;
}): InvalidPreviewRuntimeAction {
  const invalidRuntime = !input.responseOk || input.state === "stale" || input.state === "expired";
  if (!invalidRuntime) return "continue";
  if (input.cancellationPending) return "settle-cancelled";
  if (input.liveBuild) return "continue";
  return "recover";
}

/** Prefer the live runtime `s_*` sid so 409 retries cancel the Redis turn, not
 * only the BuildSession id that may have been isolated from Preview. */

export function studioOverlapCancelRefs(runtimeSid?: string | null, buildSessionId?: string | null): string[] {
  return [...new Set([runtimeSid?.trim(), buildSessionId?.trim()].filter((value): value is string => Boolean(value)))];
}

export function resolvePreviewSnapshotUnavailableMessage(input: { message?: unknown; details?: { guidance?: unknown } }): string {
  const message = typeof input.message === "string" ? input.message.trim() : "";
  const guidance = typeof input.details?.guidance === "string" ? input.details.guidance.trim() : "";
  if (message && guidance) return `${message} ${guidance}`;
  return guidance || message || SNAPSHOT_RESTORE_UNAVAILABLE_MESSAGE;
}

export const STUDIO_SYSTEM_AGENT: NonNullable<ChatMessage["agent"]> = {
  key: "studio-system",
  name: PRODUCT_NAME,
  role: "Studio",
  initial: "o",
  color: "#64748B",
};

export function normalizeSkillMd(raw: string): string {
  return raw
    .replace(/^```(?:markdown)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
}

/* Phase text → friendly display (E2B app-runtime events) */

export function phaseToDisplayText(phase: string, message?: string): string {
  const map: Record<string, string> = {
    // new app-runtime (E2B + Claude Code + Fly)
    "creating-sandbox": "Starting sandbox…",
    "writing-files": "Writing starter files…",
    "installing-deps": "Installing dependencies…",
    "starting-preview": "Starting preview…",
    "session-ready": "Sandbox ready",
    "invoking-claude": "Working…",
    "invoking-harness": "Working…",
    "harness-init": "Preparing workspace…",
    reconnecting: "Restoring session…",
    "publish-checking": "Running publish checks…",
    "publish-auto-fixing": "Fixing issues that block publish…",
    "publish-rechecking": "Rechecking…",
    "publish-checks-passed": "Publish checks passed",
    prebuilding: "Building the app…",
    packaging: "Packaging…",
    "fly-launching": "Preparing the live environment…",
    "fly-deploying": "Publishing the app…",
    thinking: "Thinking…",
    scaffolding: "Scaffolding the project…",
    generating: "Generating code…",
    saving: "Saving files…",
    done: "Build complete",
  };
  return map[phase] || message || phase;
}

export function normalizePreviewFilePath(path: string): string {
  return path
    .replace(/^\/home\/user\/app\//, "")
    .replace(/^\.\//, "")
    .trim();
}

export interface PreviewFileActivity {
  path: string;
  status: "pending" | "done";
}

export function isRuntimeSessionId(value: unknown): boolean {
  return RUNTIME_SESSION_ID_RE.test(stringValue(value));
}

export function isHttpUrl(value: string | null | undefined): boolean {
  return /^https?:\/\//i.test(stringValue(value));
}

export function isE2bPreviewUrl(value: string | null | undefined): boolean {
  return /\.e2b\.app(?:[/?#:].*)?$/i.test(stringValue(value));
}
