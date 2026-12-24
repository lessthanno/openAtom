import { type PublishState as PublishMenuState } from "../PublishMenu";
import { stringValue } from "./session-data";
import { isHttpUrl, isE2bPreviewUrl } from "./studio-runtime";

export type AppDeployFrame = {
  phase?: string;
  message?: string;
  error?: unknown;
  log?: string;
  cancelled?: boolean;
  deployed?: { url: string; flyAppName: string; firstDeploy?: boolean };
};

export function isBusyPublishState(state: PublishMenuState): boolean {
  return state.phase === "checking" || state.phase === "auto_fixing" || state.phase === "rechecking" || state.phase === "publishing";
}

export function mapDeployPhaseToPublishState(phase: string): PublishMenuState | null {
  switch (phase) {
    case "publish-checking":
      return { phase: "checking" };
    case "publish-auto-fixing":
      return { phase: "auto_fixing" };
    case "publish-rechecking":
      return { phase: "rechecking" };
    case "packaging":
    case "bundle-transfer":
    case "saving-release":
    case "fly-launching":
    case "fly-deploying":
    case "publish-verifying":
      return { phase: "publishing" };
    default:
      return null;
  }
}

export function isPublishUnconfigured(message: string): boolean {
  return /\b(?:publish(?:ing)? is not configured|FLY_(?:API_TOKEN|ORG_SLUG|REGION|PUBLIC_APPS_DOMAIN))\b/i.test(message);
}

export function toPublishFailureState(message: string): PublishMenuState {
  if (/^publish blocked:/i.test(message.trim())) {
    return {
      phase: "blocked",
      message: message.replace(/^publish blocked:\s*/i, "").trim(),
    };
  }
  return { phase: "error", message };
}

export function stablePublishedUrl(value: string | null | undefined): string {
  const url = stringValue(value);
  return isHttpUrl(url) && !isE2bPreviewUrl(url) ? url : "";
}

export function stableUrlFromPublishState(state: PublishMenuState | null | undefined): string {
  return state?.phase === "published" ? stablePublishedUrl(state.url) : "";
}
