import { loadBootstrapEnv, type BootstrapEnvLogLevel } from "./bootstrap-env";

export function writeBootstrapStderr(level: BootstrapEnvLogLevel, msg: string, err?: unknown): void {
  const detail = err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : err;
  process.stderr.write(`${JSON.stringify({ level, time: Date.now(), msg, ...(detail ? { err: detail } : {}) })}\n`);
}

loadBootstrapEnv({ warn: writeBootstrapStderr });
