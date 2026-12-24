import { readFileSync } from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

export type BootstrapEnvLogLevel = "warn" | "error" | "fatal";

export interface BootstrapEnvLoadResult {
  envPath: string;
  status: "loaded" | "missing" | "failed";
}

interface LoadBootstrapEnvOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  envFilePath?: string;
  warn?: (level: BootstrapEnvLogLevel, msg: string, err?: unknown) => void;
}

function isMissingFileError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "ENOENT";
}

export function resolveBootstrapEnvPath(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): string {
  const explicitPath = env.ATOMS_ENV_FILE?.trim();
  if (explicitPath) {
    return path.isAbsolute(explicitPath) ? explicitPath : path.resolve(cwd, explicitPath);
  }

  return path.resolve(cwd, "../.env");
}

export function loadBootstrapEnv(options: LoadBootstrapEnvOptions = {}): BootstrapEnvLoadResult {
  const env = options.env ?? process.env;
  const envPath = options.envFilePath ?? resolveBootstrapEnvPath(options.cwd, env);

  let parsed: Record<string, string>;
  try {
    parsed = dotenv.parse(readFileSync(envPath, "utf-8"));
  } catch (err) {
    if (!isMissingFileError(err)) {
      options.warn?.("warn", `[main] ${envPath} load skipped`, err);
      return { envPath, status: "failed" };
    }
    return { envPath, status: "missing" };
  }

  dotenv.populate(env, parsed, { override: false });

  return { envPath, status: "loaded" };
}
