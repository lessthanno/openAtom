/** Default Fly.io region when `FLY_REGION` is unset. Keep static fly.toml / scripts in sync. */

export const DEFAULT_FLY_REGION = "nrt";

/** Public hostname suffix of published apps. */

export const DEFAULT_FLY_PUBLIC_APPS_DOMAIN = "fly.dev";

export interface AppRuntimeEnv {
  E2B_API_KEY: string;
  E2B_TEMPLATE_ID: string;
  ANTHROPIC_AUTH_TOKEN: string;
  ANTHROPIC_BASE_URL: string;
  ANTHROPIC_DEFAULT_SONNET_MODEL: string;
  ANTHROPIC_DEFAULT_HAIKU_MODEL: string;
  FLY_API_TOKEN?: string;
  FLY_ORG_SLUG?: string;
  FLY_REGION?: string;
  FLY_PUBLIC_APPS_DOMAIN?: string;
}

export const DEFAULT_ANTHROPIC_SONNET_MODEL = "anthropic/claude-sonnet-4.6";

export const DEFAULT_ANTHROPIC_HAIKU_MODEL = "anthropic/claude-haiku-4.5";

/**
 * Strip any scheme / path so we always hand `<name>.<suffix>` to URL builders.
 * Callers pass raw env input like `https://apps.example.com/` or just the
 * bare hostname; both shapes are common in configuration files.
 */

function normalizeDomain(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const host = new URL(value).hostname.trim().replace(/^\.|\.$/g, "");
    return host || null;
  } catch {
    const host = value
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .replace(/^\.|\.$/g, "");
    return host || null;
  }
}

/**
 * Build the public URL from Fly app name + configured public domain suffix.
 */

export function buildFlyAppPublicUrl(flyAppName: string, domain?: string): string {
  const normalizedDomain = normalizeDomain(domain) ?? DEFAULT_FLY_PUBLIC_APPS_DOMAIN;
  return `https://${flyAppName}.${normalizedDomain}`;
}

/**
 * Rewrite legacy `*.fly.dev` URLs to the configured public apps domain while
 * preserving pathname/search/hash. Non-fly.dev URLs are returned as-is.
 */

export function rewriteFlyDevUrl(url: string | null | undefined, flyAppName: string | null | undefined, domain?: string): string | null {
  if (url === null || url === undefined) return url ?? null;
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!(hostname === "fly.dev" || hostname.endsWith(".fly.dev"))) {
    return trimmed;
  }

  const normalizedDomain = normalizeDomain(domain) ?? DEFAULT_FLY_PUBLIC_APPS_DOMAIN;
  const preferredLabel = flyAppName?.trim().toLowerCase();
  const firstLabel = hostname.split(".")[0] ?? "";
  const label = preferredLabel || firstLabel;
  if (!label) return trimmed;
  parsed.hostname = `${label}.${normalizedDomain}`;
  return parsed.toString();
}

export class AppRuntimeError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}

type EnvSource = AppRuntimeEnv | NodeJS.ProcessEnv | { get(key: string): string | undefined };

function hasEnvGetter(source: EnvSource): source is { get(key: string): string | undefined } {
  return typeof (source as { get?: unknown }).get === "function";
}

function readEnv(source: EnvSource, key: string): string | undefined {
  if (hasEnvGetter(source)) {
    return source.get(key);
  }
  return (source as NodeJS.ProcessEnv)[key];
}

function readTrimmedEnv(source: EnvSource, key: string): string | undefined {
  const value = readEnv(source, key)?.trim();
  return value ? value : undefined;
}

export function loadAppRuntimeEnv(source: EnvSource = process.env): AppRuntimeEnv {
  const E2B_API_KEY = readEnv(source, "E2B_API_KEY");
  const E2B_TEMPLATE_ID = readTrimmedEnv(source, "E2B_TEMPLATE_ID");
  const OPENROUTER_API_KEY = readEnv(source, "OPENROUTER_API_KEY");
  const ANTHROPIC_AUTH_TOKEN = readEnv(source, "ANTHROPIC_AUTH_TOKEN") ?? OPENROUTER_API_KEY;
  const ANTHROPIC_BASE_URL = readEnv(source, "ANTHROPIC_BASE_URL") ?? "https://openrouter.ai/api";
  const ANTHROPIC_DEFAULT_SONNET_MODEL = readEnv(source, "ANTHROPIC_DEFAULT_SONNET_MODEL") ?? DEFAULT_ANTHROPIC_SONNET_MODEL;
  const ANTHROPIC_DEFAULT_HAIKU_MODEL = readEnv(source, "ANTHROPIC_DEFAULT_HAIKU_MODEL") ?? DEFAULT_ANTHROPIC_HAIKU_MODEL;

  if (!E2B_API_KEY) throw new AppRuntimeError("Build environment is not configured: missing E2B_API_KEY", 500);
  if (!E2B_TEMPLATE_ID) throw new AppRuntimeError("Build environment is not configured: missing E2B_TEMPLATE_ID", 500);
  if (!ANTHROPIC_AUTH_TOKEN) throw new AppRuntimeError("Build environment is not configured: missing OPENROUTER_API_KEY or ANTHROPIC_AUTH_TOKEN", 500);

  return {
    E2B_API_KEY,
    E2B_TEMPLATE_ID,
    ANTHROPIC_AUTH_TOKEN,
    ANTHROPIC_BASE_URL,
    ANTHROPIC_DEFAULT_SONNET_MODEL,
    ANTHROPIC_DEFAULT_HAIKU_MODEL,
    FLY_API_TOKEN: readEnv(source, "FLY_API_TOKEN"),
    FLY_ORG_SLUG: readEnv(source, "FLY_ORG_SLUG"),
    FLY_REGION: readEnv(source, "FLY_REGION") || DEFAULT_FLY_REGION,
    FLY_PUBLIC_APPS_DOMAIN: normalizeDomain(readTrimmedEnv(source, "FLY_PUBLIC_APPS_DOMAIN")) ?? DEFAULT_FLY_PUBLIC_APPS_DOMAIN,
  };
}

export function assertFlyEnv(
  env: AppRuntimeEnv
): asserts env is AppRuntimeEnv & Required<Pick<AppRuntimeEnv, "FLY_API_TOKEN" | "FLY_ORG_SLUG" | "FLY_REGION" | "FLY_PUBLIC_APPS_DOMAIN">> {
  if (!env.FLY_API_TOKEN) {
    throw new AppRuntimeError("Publish is not configured: missing FLY_API_TOKEN", 500);
  }
  if (!env.FLY_ORG_SLUG) {
    throw new AppRuntimeError("Publish is not configured: missing FLY_ORG_SLUG", 500);
  }
  if (!env.FLY_PUBLIC_APPS_DOMAIN) {
    env.FLY_PUBLIC_APPS_DOMAIN = DEFAULT_FLY_PUBLIC_APPS_DOMAIN;
  }
}
